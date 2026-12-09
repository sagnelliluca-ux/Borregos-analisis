"""«Estado de juego»: SERVICE / PLAY / NO-PLAY from short windows of video (phase 2 uses it to segment rallies).

The model is volleyball_analytics' VideoMAE-base of December 2023 (the only one published): 16 frames of 224×224
from a 1-second window, 3 classes. Its weights (345 MB) are downloaded only in phase 2, after you confirm. Until
then «Medir rendimiento» measures its cost with the same architecture (MODEL_CONFIG below, read from the
checkpoint's config.json) and random weights: the time and memory of a network do not depend on its weights.

It needs the optional component «estado-de-juego» (transformers); see components.py.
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
STATES = {"no-play": "Sin juego", "play": "Juego", "service": "Saque"}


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
