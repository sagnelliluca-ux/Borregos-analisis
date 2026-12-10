"""Decodes a recording while the camera is still uploading it.

The camera (a phone or the computer's camera) records with MediaRecorder and the browser appends 0.5 s blocks to
`<videos>/<id>.bin` as they arrive. This reader follows that file: every new byte goes to FFmpeg's input (a pipe), and
FFmpeg returns raw frames (YUV4MPEG) at a fixed rate, scaled to at most `max_width` pixels wide. With a constant rate
the moment of frame i is i / fps from the start of the recording — the same clock as the video in the Videoteca.

When the recording ends (`end()`), what is left in the file is read once, at once, and the file is never opened
again: the server remuxes it right after (on Windows a file that another program has open cannot be replaced).
"""
from __future__ import annotations

import os
import subprocess
import sys
import threading
import time
from pathlib import Path

import cv2
import numpy as np

from ..errors import VisionError

POLL_S = 0.1


def ffmpeg_bin() -> str:
    """FFmpeg as the app's server found it (the copy inside the .exe on Windows), else the one on PATH."""
    return os.environ.get("FFMPEG_PATH") or "ffmpeg"


class GrowingReader:
    def __init__(self, path: Path, fps: float = 30.0, max_width: int = 1280):
        self.path, self.fps, self.max_width = Path(path), float(fps), int(max_width)
        self.proc: subprocess.Popen | None = None
        self.fed = 0                       # bytes of the file already given to FFmpeg
        self.first_bytes_at: float | None = None
        self.error: str | None = None
        self.size: tuple[int, int] | None = None
        self._lock = threading.Lock()
        self._end = threading.Event()
        self._fed_all = threading.Event()
        self._tail = b""
        self._stderr: list[str] = []

    def start(self) -> None:
        vf = f"fps={self.fps:g},scale='min({self.max_width},iw)':-2"
        args = [ffmpeg_bin(), "-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-an", "-sn", "-vf", vf,
                "-pix_fmt", "yuv420p", "-f", "yuv4mpegpipe", "pipe:1"]
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
        try:
            self.proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=flags)
        except FileNotFoundError:
            raise VisionError("no_ffmpeg", "No se encuentra FFmpeg para leer la grabación en vivo.",
                              "La app de Windows lo trae incluido; en desarrollo, instálalo o indica FFMPEG_PATH.", status=500)
        threading.Thread(target=self._feed, daemon=True, name="vivo-feed").start()
        threading.Thread(target=self._drain_err, daemon=True, name="vivo-ffmpeg-err").start()

    def _read_new(self) -> bytes:
        """New bytes of the file (opened only for this read)."""
        try:
            n = self.path.stat().st_size
        except FileNotFoundError:
            return b""
        if n <= self.fed:
            return b""
        with open(self.path, "rb") as f:
            f.seek(self.fed)
            chunk = f.read(n - self.fed)
        self.fed += len(chunk)
        return chunk

    def _feed(self) -> None:
        assert self.proc and self.proc.stdin
        try:
            while True:
                with self._lock:
                    ended = self._end.is_set()
                    chunk = self._tail if ended else self._read_new()
                if chunk:
                    self.first_bytes_at = self.first_bytes_at or time.time()
                    self.proc.stdin.write(chunk)
                    self.proc.stdin.flush()
                if ended:
                    break
                if not chunk:
                    time.sleep(POLL_S)
        except (BrokenPipeError, OSError, ValueError) as e:
            self.error = self.error or f"FFmpeg dejó de leer: {e}"
        finally:
            self._fed_all.set()
            try:
                self.proc.stdin.close()
            except Exception:  # noqa: BLE001
                pass

    def _drain_err(self) -> None:
        assert self.proc and self.proc.stderr
        for line in self.proc.stderr:
            self._stderr.append(line.decode("utf-8", "replace").strip())
            del self._stderr[:-20]

    def end(self) -> None:
        """The recording ended: take what is left of the file now (and never open it again)."""
        with self._lock:
            if self._end.is_set():
                return
            self._tail = self._read_new()
            self._end.set()

    @property
    def ended(self) -> bool:
        return self._end.is_set()

    def frames(self):
        """(frame index, ms since the start of the recording, BGR image) until the recording ends."""
        assert self.proc and self.proc.stdout
        out = self.proc.stdout
        hdr = out.readline()
        if not hdr.startswith(b"YUV4MPEG2"):
            if self._stderr:
                self.error = self.error or "FFmpeg no pudo leer la grabación: " + self._stderr[-1]
            return
        fields = {t[:1]: t[1:] for t in hdr.decode("ascii", "replace").split()[1:]}
        w, h = int(fields["W"]), int(fields["H"])
        self.size = (w, h)
        size = w * h * 3 // 2
        i = 0
        while True:
            line = out.readline()
            if not line:
                return
            buf = out.read(size)
            if len(buf) < size:
                return
            img = cv2.cvtColor(np.frombuffer(buf, np.uint8).reshape(h * 3 // 2, w), cv2.COLOR_YUV2BGR_I420)
            yield i, int(round(i * 1000 / self.fps)), img
            i += 1

    def close(self) -> None:
        self.end()
        if self.proc and self.proc.poll() is None:
            try:
                self.proc.kill()
            except Exception:  # noqa: BLE001
                pass
