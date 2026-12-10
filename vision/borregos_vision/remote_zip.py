"""One file out of a ZIP on the web, without downloading the whole ZIP.

Some weights are published inside large ZIPs on Google Drive (e.g. 13 MB for a 6 MB model, 913 MB for a 345 MB
one). The ZIP's index is at its end, so with HTTP range requests only that index and the bytes of the useful file
travel. Before a file is used, its size and CRC-32 are checked against the ZIP's own index — and against the values
pinned in the engine definition when there are any — and its SHA-256 is computed.

Google Drive answers a large file with a «could not scan for viruses» page instead of the file; that page carries the
confirmed address. When Drive refuses (download quota of a popular file) the error says so and the app offers the
manual import: you download the ZIP in your browser and the same checks run on that file.
"""
from __future__ import annotations

import hashlib
import html
import os
import re
import struct
import urllib.error
import urllib.parse
import urllib.request
import zipfile
import zlib
from pathlib import Path
from typing import Callable

from .errors import VisionError

DRIVE_DOWNLOAD = "https://drive.usercontent.google.com/download?id={id}&export=download"
DRIVE_PAGE = "https://drive.google.com/file/d/{id}/view"
UA = "Mozilla/5.0 (borregos-vision)"
TAIL = 1 << 16
WHOLE_LIMIT = 64 << 20  # a server that ignores Range: fetch the whole ZIP only if it is small


def drive_url(file_id: str) -> str:
    return DRIVE_DOWNLOAD.format(id=urllib.parse.quote(file_id))


def drive_page(file_id: str) -> str:
    return DRIVE_PAGE.format(id=urllib.parse.quote(file_id))


def _blocked(detail: str) -> VisionError:
    return VisionError("drive_blocked", "Google Drive no entregó el archivo.",
                       f"{detail} Descárgalo en tu navegador desde la ficha del motor y usa «Importar ZIP descargado».")


def _request(url: str, rng: str | None):
    req = urllib.request.Request(url, headers={"User-Agent": UA, **({"Range": f"bytes={rng}"} if rng else {})})
    try:
        return urllib.request.urlopen(req, timeout=120)
    except urllib.error.HTTPError as e:
        if e.code in (403, 429):
            raise _blocked(f"Respondió {e.code} (límite de descargas o acceso denegado).")
        raise VisionError("network", "No se pudo descargar el archivo.", f"El servidor respondió {e.code}.")
    except OSError as e:
        raise VisionError("network", "No se pudo descargar el archivo.", f"Revisa la conexión a internet ({e}).")


def _confirm_url(page: str, base: str) -> str | None:
    """The address in Drive's «could not scan for viruses» form (relative ones resolved against `base`), or None."""
    form = re.search(r'<form[^>]+id="download-form"[^>]*action="([^"]+)"', page) or re.search(r'<form[^>]+action="([^"]+)"', page)
    if not form:
        return None
    fields = dict(re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]*)"', page))
    if "id" not in fields:
        return None
    return urllib.parse.urljoin(base, html.unescape(form.group(1))) + "?" + urllib.parse.urlencode(fields)


class Remote:
    """A remote file read by byte ranges (Drive's warning page resolved once)."""

    def __init__(self, url: str):
        self.url = url
        self.total: int | None = None

    def read(self, rng: str) -> bytes:
        with self._open(rng) as r:
            return r.read()

    def _open(self, rng: str):
        r = _request(self.url, rng)
        ctype = (r.headers.get("Content-Type") or "").lower()
        if "text/html" in ctype:
            page = r.read(400_000).decode("utf-8", "replace")
            r.close()
            nxt = _confirm_url(page, self.url)
            if nxt and nxt != self.url:
                self.url = nxt
                return self._open(rng)
            low = page.lower()
            if "quota" in low or "too many users" in low or "cuota" in low:
                raise _blocked("Superó el límite de descargas de ese archivo por hoy.")
            raise _blocked("Respondió con una página en lugar del archivo.")
        if r.status == 200:
            n = int(r.headers.get("Content-Length") or 0)
            if not n or n > WHOLE_LIMIT:
                r.close()
                raise VisionError("network", "El servidor no permite descargar solo una parte del archivo.",
                                  "Descarga el ZIP en tu navegador y usa «Importar ZIP descargado».")
            self.total = n
            return _Whole(r, rng)
        m = re.search(r"/(\d+)$", r.headers.get("Content-Range") or "")
        if m:
            self.total = int(m.group(1))
        return r


class _Whole:
    """A server that ignored Range sent the whole (small) file: serve the asked range from memory."""

    def __init__(self, r, rng: str):
        data = r.read()
        r.close()
        a, _, b = rng.partition("-")
        if a == "":
            self.data = data[-int(b):]
        else:
            self.data = data[int(a):(int(b) + 1) if b else None]
        self.pos = 0

    def read(self, n: int = -1) -> bytes:
        out = self.data[self.pos:] if n < 0 else self.data[self.pos:self.pos + n]
        self.pos += len(out)
        return out

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def close(self):
        pass


def _entries(cd: bytes) -> list[dict]:
    out, p = [], 0
    while cd[p:p + 4] == b"PK\x01\x02":
        method = struct.unpack("<H", cd[p + 10:p + 12])[0]
        crc, comp, size = struct.unpack("<III", cd[p + 16:p + 28])
        nl, xl, cl = struct.unpack("<HHH", cd[p + 28:p + 34])
        off = struct.unpack("<I", cd[p + 42:p + 46])[0]
        name = cd[p + 46:p + 46 + nl].decode("utf-8", "replace")
        extra = cd[p + 46 + nl:p + 46 + nl + xl]
        if 0xFFFFFFFF in (comp, size, off):  # ZIP64 sizes/offset in the extra field
            k = 0
            while k + 4 <= len(extra):
                hid, hl = struct.unpack("<HH", extra[k:k + 4])
                if hid == 1:
                    vals = list(struct.unpack("<" + "Q" * (hl // 8), extra[k + 4:k + 4 + 8 * (hl // 8)]))
                    if size == 0xFFFFFFFF:
                        size = vals.pop(0)
                    if comp == 0xFFFFFFFF:
                        comp = vals.pop(0)
                    if off == 0xFFFFFFFF:
                        off = vals.pop(0)
                k += 4 + hl
        out.append({"name": name, "method": method, "crc32": f"{crc:08x}", "compressed": comp, "size": size, "offset": off})
        p += 46 + nl + xl + cl
    return out


def _tail(remote: Remote) -> bytes:
    """The last bytes of the file. Some stores (GitHub's release assets on Azure) refuse a suffix range
    («bytes=-N», 501): then the size comes from a one-byte read and the tail is asked as an absolute range."""
    try:
        return remote.read(f"-{TAIL}")
    except VisionError as e:
        if e.code != "network" or not e.hint or not any(c in e.hint for c in ("501", "416")):
            raise
    remote.read("0-0")
    if not remote.total:
        raise VisionError("network", "El servidor no dice el tamaño del archivo.", "Descárgalo en tu navegador e impórtalo.")
    return remote.read(f"{max(0, remote.total - TAIL)}-{remote.total - 1}")


def index(remote: Remote) -> list[dict]:
    """The ZIP's table of contents, read from its last bytes."""
    tail = _tail(remote)
    total = remote.total or len(tail)
    i = tail.rfind(b"PK\x05\x06")
    if i < 0:
        raise VisionError("bad_zip", "El archivo descargado no es un ZIP válido.")
    n, cd_size, cd_off = struct.unpack("<HII", tail[i + 10:i + 20])
    if cd_off == 0xFFFFFFFF or n == 0xFFFF:
        j = tail.rfind(b"PK\x06\x06")
        n, cd_size, cd_off = struct.unpack("<QQQ", tail[j + 32:j + 56])
    start_in_tail = len(tail) - (total - cd_off)
    cd = tail[start_in_tail:start_in_tail + cd_size] if start_in_tail >= 0 else remote.read(f"{cd_off}-{cd_off + cd_size - 1}")
    return _entries(cd)


def find(entries: list[dict], member: str) -> dict:
    """The entry whose path ends with `member` (the whole path, or its last components)."""
    hits = [e for e in entries if e["name"] == member or e["name"].endswith("/" + member.lstrip("/"))]
    if len(hits) != 1:
        raise VisionError("bad_zip", "El ZIP no contiene el archivo esperado." if not hits else "El ZIP contiene el archivo esperado más de una vez.",
                          member)
    return hits[0]


def _check(e: dict, expected_size: int | None, expected_crc: str | None, what: str) -> None:
    if expected_size is not None and e["size"] != expected_size:
        raise VisionError("checksum", f"{what[:1].upper()}{what[1:]} no tiene el tamaño esperado.",
                          f"Esperado {expected_size} bytes, el ZIP dice {e['size']}. No se usó.")
    if expected_crc and e["crc32"] != expected_crc:
        raise VisionError("checksum", f"{what[:1].upper()}{what[1:]} no es el esperado (CRC-32).", "No se usó.")


def _inflate_to(chunks, dst: Path, e: dict, what: str, progress, cancelled) -> dict | None:
    """Writes the (deflated or stored) bytes to dst.part, verifying size and CRC-32; returns SHA-256 and size."""
    tmp = dst.with_suffix(dst.suffix + ".part")
    dst.parent.mkdir(parents=True, exist_ok=True)
    inflater = zlib.decompressobj(-15) if e["method"] == 8 else None
    if e["method"] not in (0, 8):
        raise VisionError("bad_zip", "El ZIP usa una compresión no soportada.", f"Método {e['method']}.")
    crc, size, sha, got = 0, 0, hashlib.sha256(), 0
    done = False
    try:
        with open(tmp, "wb") as f:
            for chunk in chunks:
                if cancelled():
                    return None
                got += len(chunk)
                data = inflater.decompress(chunk) if inflater else chunk
                f.write(data)
                crc = zlib.crc32(data, crc)
                size += len(data)
                sha.update(data)
                progress(min(0.99, got / max(1, e["compressed"])), f"Descargando {what}: {got >> 20} de {e['compressed'] >> 20} MB")
            if inflater:
                data = inflater.flush()
                f.write(data)
                crc = zlib.crc32(data, crc)
                size += len(data)
                sha.update(data)
        if size != e["size"] or f"{crc & 0xFFFFFFFF:08x}" != e["crc32"]:
            raise VisionError("checksum", f"{what[:1].upper()}{what[1:]} llegó dañado (tamaño o CRC-32 distintos).", "No se usó. Inténtalo de nuevo.")
        os.replace(tmp, dst)
        done = True
    except (OSError, zlib.error) as ex:
        raise VisionError("network", f"La descarga de {what} se cortó.", f"Inténtalo de nuevo ({ex}).")
    finally:
        if not done:
            tmp.unlink(missing_ok=True)
    return {"sha256": sha.hexdigest(), "bytes": size, "crc32": e["crc32"]}


def fetch_member(url: str, member: str, dst: Path, *, expected_size: int | None = None, expected_crc: str | None = None,
                 what: str = "el archivo", progress: Callable[[float, str], None] = lambda *_: None,
                 cancelled: Callable[[], bool] = lambda: False) -> dict | None:
    """Downloads only `member` of the remote ZIP into dst. Returns {sha256, bytes, crc32, zipBytes, transferred}
    or None if cancelled."""
    remote = Remote(url)
    e = find(index(remote), member)
    _check(e, expected_size, expected_crc, what)
    head = remote.read(f"{e['offset']}-{e['offset'] + 29}")
    if head[:4] != b"PK\x03\x04":
        raise VisionError("bad_zip", "El ZIP no tiene el formato esperado.", member)
    nl, xl = struct.unpack("<HH", head[26:30])
    start = e["offset"] + 30 + nl + xl
    end = start + e["compressed"] - 1

    def chunks():
        if e["compressed"] == 0:
            return
        with remote._open(f"{start}-{end}") as r:
            while chunk := r.read(1 << 20):
                yield chunk

    out = _inflate_to(chunks(), dst, e, what, progress, cancelled)
    if out is not None:
        out.update({"zipBytes": remote.total, "transferred": e["compressed"], "member": e["name"]})
    return out


def extract_member(zip_path: Path, member: str, dst: Path, *, expected_size: int | None = None, expected_crc: str | None = None,
                   what: str = "el archivo") -> dict:
    """The same checks on a ZIP you downloaded yourself (manual import)."""
    try:
        with zipfile.ZipFile(zip_path) as z:
            infos = [{"name": i.filename, "method": i.compress_type, "crc32": f"{i.CRC:08x}", "compressed": i.compress_size,
                      "size": i.file_size, "offset": i.header_offset} for i in z.infolist()]
            e = find(infos, member)
            _check(e, expected_size, expected_crc, what)
            tmp = dst.with_suffix(dst.suffix + ".part")
            dst.parent.mkdir(parents=True, exist_ok=True)
            sha, crc, size = hashlib.sha256(), 0, 0
            with z.open(e["name"]) as src, open(tmp, "wb") as f:
                while chunk := src.read(1 << 20):
                    f.write(chunk)
                    sha.update(chunk)
                    crc = zlib.crc32(chunk, crc)
                    size += len(chunk)
    except zipfile.BadZipFile:
        raise VisionError("bad_zip", "El archivo no es un ZIP válido.", "Descárgalo de nuevo desde la ficha del motor.")
    if size != e["size"] or f"{crc & 0xFFFFFFFF:08x}" != e["crc32"]:
        tmp.unlink(missing_ok=True)
        raise VisionError("checksum", f"{what[:1].upper()}{what[1:]} del ZIP está dañado.", "Descárgalo de nuevo.")
    os.replace(tmp, dst)
    return {"sha256": sha.hexdigest(), "bytes": size, "crc32": e["crc32"], "member": e["name"]}
