"""<video>.vision/aceptacion.json — what of this video was accepted into its match (phase C), batch by batch.

The match itself only receives operations (written by the app through the match's own log, never from here). This
file keeps, per video:
    matchId, nearTeam ('H' | 'A': the team on the camera's near side in the set being accepted),
    lot {enabled, threshold}   batches are off until you turn them on
    batches [{id, at, kind (rally | lote), threshold, rallies [{startMs, endMs}], before {...}, backup, opIds (planned, then written),
              state (escribiendo | hecho | deshecho), undoneAt, undoOpIds}]
    skipped [{startMs, endMs, at}]  rallies you chose not to write
Before every batch the app sends the whole operation log of the match as it was: it is kept in
<video>.vision/respaldos-aceptacion/<batch>.json (the backup of the state before the batch) and can be downloaded.
Only the latest batch still in the match can be undone (the log is replayed in order).
"""
from __future__ import annotations

import re
from pathlib import Path

from ..errors import VisionError
from ..store import LOCK, now_iso, read_json, write_json

ID = re.compile(r"^[A-Za-z0-9-]{1,64}$")
STATES = ("escribiendo", "hecho", "deshecho")
MAX_OPS_IN_BACKUP = 200_000


def file(vdir: Path) -> Path:
    return vdir / "aceptacion.json"


def backup_dir(vdir: Path) -> Path:
    return vdir / "respaldos-aceptacion"


def _check_id(v, what: str) -> str:
    if not isinstance(v, str) or not ID.match(v):
        raise VisionError("bad_param", f"{what}: identificador no válido.")
    return v


def _rally(r) -> dict:
    try:
        a, b = int(r["startMs"]), int(r["endMs"])
    except (KeyError, TypeError, ValueError):
        raise VisionError("bad_param", "Cada rally lleva startMs y endMs.")
    if a < 0 or b < a:
        raise VisionError("bad_param", "Rally con tiempos no válidos.")
    return {"startMs": a, "endMs": b}


def read(vdir: Path) -> dict | None:
    return read_json(file(vdir))


def _load(vdir: Path) -> dict:
    return read_json(file(vdir)) or {"schemaVersion": 1, "matchId": None, "nearTeam": None, "lot": {"enabled": False, "threshold": 0.8},
                                      "batches": [], "skipped": []}


def setup(vdir: Path, body: dict) -> dict:
    with LOCK:
        rec = _load(vdir)
        if "matchId" in body:
            rec["matchId"] = _check_id(body["matchId"], "matchId")
        if "nearTeam" in body:
            if body["nearTeam"] not in ("H", "A"):
                raise VisionError("bad_param", "nearTeam debe ser H o A.")
            rec["nearTeam"] = body["nearTeam"]
        if "lot" in body:
            lot = body["lot"] or {}
            try:
                thr = float(lot.get("threshold", rec["lot"]["threshold"]))
            except (TypeError, ValueError):
                raise VisionError("bad_param", "El umbral no es un número.")
            if not 0.3 <= thr <= 1.0:
                raise VisionError("bad_param", "El umbral debe estar entre 0,3 y 1.")
            rec["lot"] = {"enabled": bool(lot.get("enabled", rec["lot"]["enabled"])), "threshold": round(thr, 3)}
        rec["updatedAt"] = now_iso()
        write_json(file(vdir), rec)
        return rec


def start_batch(vdir: Path, body: dict) -> dict:
    """Records a batch before its operations are written, with the backup of the match log as it was."""
    bid = _check_id(body.get("id"), "id")
    kind = body.get("kind")
    if kind not in ("rally", "lote"):
        raise VisionError("bad_param", "kind debe ser rally o lote.")
    rallies = [_rally(r) for r in body.get("rallies") or []]
    if not rallies:
        raise VisionError("bad_param", "Un lote lleva al menos un rally.")
    ops = (body.get("backup") or {}).get("ops")
    if not isinstance(ops, list) or len(ops) > MAX_OPS_IN_BACKUP:
        raise VisionError("bad_param", "Falta el respaldo del registro del partido (backup.ops).")
    match_id = _check_id(body.get("matchId"), "matchId")
    planned = body.get("opIds") or []
    if not isinstance(planned, list) or not all(isinstance(i, str) and ID.match(i) for i in planned):
        raise VisionError("bad_param", "opIds no válidos.")
    with LOCK:
        rec = _load(vdir)
        if rec["matchId"] and rec["matchId"] != match_id:
            raise VisionError("bad_param", "Este video está aceptado en otro partido.")
        if any(b["id"] == bid for b in rec["batches"]):
            raise VisionError("bad_param", "Ese lote ya existe.")
        if any(b["state"] == "escribiendo" for b in rec["batches"]):
            raise VisionError("busy", "Hay un lote a medio escribir: termínalo o deshazlo antes.", status=409)
        backup_dir(vdir).mkdir(parents=True, exist_ok=True)
        write_json(backup_dir(vdir) / f"{bid}.json", {"batchId": bid, "matchId": match_id, "at": now_iso(), "ops": ops})
        thr = body.get("threshold")
        rec["matchId"] = match_id
        rec["batches"].append({
            "id": bid, "at": now_iso(), "kind": kind, "threshold": None if thr is None else round(float(thr), 3), "rallies": rallies,
            "before": body.get("before") or {}, "backup": f"respaldos-aceptacion/{bid}.json", "backupOps": len(ops),
            "opIds": planned, "state": "escribiendo", "undoneAt": None, "undoOpIds": [], "summary": body.get("summary") or {}})
        write_json(file(vdir), rec)
        return rec


def _batch(rec: dict, bid: str) -> dict:
    b = next((x for x in rec["batches"] if x["id"] == bid), None)
    if not b:
        raise VisionError("not_found", "Ese lote no existe.", status=404)
    return b


def finish_batch(vdir: Path, bid: str, body: dict) -> dict:
    """The operations written (their ids), or the undo (the void operations that removed them)."""
    with LOCK:
        rec = _load(vdir)
        b = _batch(rec, bid)
        state = body.get("state")
        if state not in STATES:
            raise VisionError("bad_param", "Estado de lote no válido.")
        if state == "hecho":
            ids = body.get("opIds", b["opIds"])  # the ids written (default: the ones planned at the start)
            if not isinstance(ids, list) or not all(isinstance(i, str) and ID.match(i) for i in ids):
                raise VisionError("bad_param", "opIds no válidos.")
            b["opIds"] = ids
            b["after"] = body.get("after") or {}
        elif state == "deshecho":
            later = [x for x in rec["batches"][rec["batches"].index(b) + 1:] if x["state"] != "deshecho"]
            if later:
                raise VisionError("not_last", "Solo se puede deshacer el último lote que sigue en el partido.", status=409)
            ids = body.get("undoOpIds") or []
            if not isinstance(ids, list) or not all(isinstance(i, str) and ID.match(i) for i in ids):
                raise VisionError("bad_param", "undoOpIds no válidos.")
            b["undoOpIds"], b["undoneAt"] = ids, now_iso()
        b["state"] = state
        write_json(file(vdir), rec)
        return rec


def skip(vdir: Path, body: dict, on: bool) -> dict:
    r = _rally(body)
    with LOCK:
        rec = _load(vdir)
        rec["skipped"] = [s for s in rec["skipped"] if abs(s["startMs"] - r["startMs"]) > 300]
        if on:
            rec["skipped"].append({**r, "at": now_iso()})
            rec["skipped"].sort(key=lambda s: s["startMs"])
        write_json(file(vdir), rec)
        return rec


def backup_path(vdir: Path, bid: str) -> Path:
    _check_id(bid, "lote")
    f = backup_dir(vdir) / f"{bid}.json"
    if not f.exists():
        raise VisionError("not_found", "Ese respaldo no existe.", status=404)
    return f
