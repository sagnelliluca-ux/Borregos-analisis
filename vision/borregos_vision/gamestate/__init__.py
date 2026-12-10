"""«Estado de juego»: SERVICE / PLAY / NO-PLAY from 1-second windows of video, to segment the rallies.

The model is volleyball_analytics' VideoMAE-base of December 2023 (the only one published; stack key «estado»):
16 frames of 224×224 from a 1-second window, 3 classes. MODEL_CONFIG (read from its config.json) builds the same
architecture with random weights for «Medir rendimiento» when the weights are not downloaded yet.

It needs the optional component «estado-de-juego» (transformers); see components.py. Per video, the windows, the
segments, the rallies and your corrections live in <video>.vision/gamestate.json (see segments.py).
"""
from __future__ import annotations

#: Architecture of game-state/3-states/checkpoint/config.json (volleyball_analytics, Google Drive, read in phase 0).
MODEL_CONFIG = {
    "model_type": "videomae", "hidden_size": 768, "num_hidden_layers": 12, "num_attention_heads": 12, "intermediate_size": 3072,
    "hidden_act": "gelu", "hidden_dropout_prob": 0.0, "attention_probs_dropout_prob": 0.0, "initializer_range": 0.02,
    "layer_norm_eps": 1e-12, "image_size": 224, "patch_size": 16, "num_channels": 3, "num_frames": 16, "tubelet_size": 2,
    "qkv_bias": True, "use_mean_pooling": True, "norm_pix_loss": False,
    "decoder_num_attention_heads": 6, "decoder_hidden_size": 384, "decoder_num_hidden_layers": 4, "decoder_intermediate_size": 1536,
    "id2label": {"0": "no-play", "1": "play", "2": "service"}, "label2id": {"no-play": 0, "play": 1, "service": 2},
    "problem_type": "single_label_classification",
}
STATES = ("service", "play", "no-play")
LABELS = {"service": "Saque", "play": "Juego", "no-play": "Sin juego"}


def available() -> bool:
    import importlib.util
    return importlib.util.find_spec("transformers") is not None


def build_model(device: str = "cpu", half: bool = False):
    """VideoMAE-base with the published model's architecture and random weights (no file, no network)."""
    import torch
    from transformers import VideoMAEConfig, VideoMAEForVideoClassification

    torch.manual_seed(0)
    m = VideoMAEForVideoClassification(VideoMAEConfig(**MODEL_CONFIG)).eval()
    m = m.to(device)
    return m.half() if half else m


# ───────────── The real model (stack «estado») ─────────────

_CACHE: dict = {}


class Model:
    def __init__(self, net, labels: dict[int, str], device: str, half: bool, sha: str):
        self.net, self.labels, self.device, self.half, self.sha256 = net, labels, device, half, sha

    def classify(self, windows):
        """windows: (B, 16, 3, 224, 224) float32 from preprocess.prepare → [{state, conf, probs}] per window."""
        import numpy as np
        import torch

        x = torch.from_numpy(np.ascontiguousarray(windows)).to(self.device)
        x = x.half() if self.half else x
        with torch.inference_mode():
            probs = torch.softmax(self.net(pixel_values=x).logits.float(), dim=-1).cpu().numpy()
        out = []
        for row in probs:
            k = int(row.argmax())
            out.append({"state": self.labels[k], "conf": round(float(row[k]), 4),
                        "probs": {self.labels[i]: round(float(v), 4) for i, v in enumerate(row)}})
        return out


def load(p) -> Model:
    """volleyball_analytics' VideoMAE from models/stack/estado (local files only, never the network)."""
    import os

    from .. import gpu, stack
    from ..errors import VisionError

    stack.require(p, "estado")
    if not available():
        raise VisionError("needs_component", "Falta el componente opcional «Estado de juego» (transformers).",
                          "Se instala al descargar el modelo en Visión → Modelos, o en Módulo → Componentes opcionales.")
    sha = stack.sha_of(p, "estado")
    dev = gpu.torch_device()
    key = (sha, dev)
    if key in _CACHE:
        return _CACHE[key]
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
    import torch
    from transformers import VideoMAEForVideoClassification

    half = dev != "cpu"
    if half:
        gpu.ensure_free(800, "el modelo de estado de juego (VideoMAE)")
    net = VideoMAEForVideoClassification.from_pretrained(str(stack.folder(p, "estado")), local_files_only=True,
                                                         dtype=torch.float16 if half else torch.float32).eval().to(dev)
    labels = {int(k): str(v) for k, v in net.config.id2label.items()}
    if sorted(labels.values()) != sorted(STATES):
        raise VisionError("bad_model", "El modelo de estado de juego no tiene las clases esperadas.", ", ".join(labels.values()))
    _CACHE.clear()
    _CACHE[key] = Model(net, labels, dev, half, sha)
    return _CACHE[key]


# ───────────── <video>.vision/gamestate.json ─────────────

def file(vdir):
    return vdir / "gamestate.json"


def read(vdir) -> dict | None:
    from ..store import read_json
    from . import segments

    gs = read_json(file(vdir))
    if gs:
        gs.update(segments.summarize(gs.get("windows") or [], gs.get("corrections") or []))
    return gs


def correct(vdir, start_ms: int, end_ms: int, state: str | None) -> dict:
    """Your correction of a stretch (state None removes the corrections that overlap it). Kept to retrain later."""
    from ..errors import VisionError
    from ..store import LOCK, now_iso, read_json, write_json

    with LOCK:
        gs = read_json(file(vdir))
        if not gs:
            raise VisionError("not_found", "Este video no tiene estado de juego (vuelve a analizarlo con el modelo descargado).", status=404)
        if end_ms <= start_ms:
            raise VisionError("bad_param", "El tramo corregido debe tener duración.")
        cs = [c for c in gs.get("corrections") or [] if c["endMs"] <= start_ms or c["startMs"] >= end_ms]
        if state is not None:
            if state not in STATES:
                raise VisionError("bad_param", "Estado desconocido (service, play o no-play).")
            cs.append({"startMs": int(start_ms), "endMs": int(end_ms), "state": state, "at": now_iso()})
        gs["corrections"] = sorted(cs, key=lambda c: c["startMs"])
        write_json(file(vdir), gs)
    return read(vdir)
