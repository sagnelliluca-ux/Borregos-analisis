"""Training process: `python -m borregos_vision.train_worker <run_dir>`.

Reads run_dir/config.json, trains with Ultralytics and appends one JSON line per event to progress.jsonl:
start · batch (at most once a second) · epoch · final_eval · end. On failure writes error.json.
"""
from __future__ import annotations

import json
import sys
import time
import traceback
from pathlib import Path

from borregos_vision import CLASSES
from borregos_vision.errors import friendly


def metrics_of(m, classes=CLASSES) -> dict:
    """Overall and per-class metrics from a DetMetrics object."""
    p, r, map50, mapx = (float(v) for v in m.box.mean_results())
    per = {}
    idx = [int(i) for i in getattr(m, "ap_class_index", [])]
    for c, name in enumerate(classes):
        if c in idx:
            cp, cr, c50, cx = (float(v) for v in m.class_result(idx.index(c))[:4])
            per[name] = {"precision": cp, "recall": cr, "map50": c50, "map": cx}
        else:
            per[name] = None  # no instances of this class in the validation set
    return {"metrics": {"precision": p, "recall": r, "map50": map50, "map": mapx}, "perClass": per}


def main(run_dir: str) -> int:
    run = Path(run_dir)
    cfg = json.loads((run / "config.json").read_text(encoding="utf-8"))
    q = cfg["params"]
    classes = tuple(cfg.get("classes") or CLASSES)
    out = open(run / "progress.jsonl", "a", encoding="utf-8")

    def emit(**e):
        e.setdefault("at", time.time())
        out.write(json.dumps(e, ensure_ascii=False) + "\n")
        out.flush()

    state = {"t0": time.time(), "epoch_t0": time.time(), "last_batch": 0.0, "epoch_times": [], "start_epoch": 0, "b": 0}

    try:
        import torch
        import ultralytics
        from ultralytics import YOLO

        device_name = torch.cuda.get_device_name(0) if cfg["device"] != "cpu" and torch.cuda.is_available() else "CPU"
        if cfg.get("resume"):
            model = YOLO(str(run / "train" / "weights" / "last.pt"))
        else:
            model = YOLO(cfg["base"])

        def eta(trainer, frac_epoch: float) -> float | None:
            times = state["epoch_times"]
            per = (sum(times) / len(times)) if times else None
            if per is None and frac_epoch > 0:
                per = (time.time() - state["epoch_t0"]) / frac_epoch
            if per is None:
                return None
            remaining = trainer.epochs - trainer.epoch - frac_epoch
            return max(0.0, remaining * per)

        def on_train_start(trainer):
            state["start_epoch"] = trainer.start_epoch
            emit(t="start", epochs=trainer.epochs, startEpoch=trainer.start_epoch, device=device_name,
                 batch=trainer.batch_size, imgsz=trainer.args.imgsz)

        def on_train_epoch_start(trainer):
            state["epoch_t0"] = time.time()

        def on_train_batch_end(trainer):
            now = time.time()
            if now - state["last_batch"] < 1:
                return
            state["last_batch"] = now
            nb = len(trainer.train_loader)
            b = min(nb, state["b"])
            emit(t="batch", epoch=trainer.epoch + 1, epochs=trainer.epochs, batch=b, nb=nb, eta=eta(trainer, b / max(1, nb)))

        def count_batch(trainer):
            # Ultralytics does not expose the batch index to callbacks; count it here (reset every epoch).
            state["b"] = state.get("b", 0) + 1

        def on_fit_epoch_end(trainer):
            if state.get("final"):
                return  # Ultralytics calls this once more for the final validation of best.pt (as epoch N+1)
            dt = time.time() - state["epoch_t0"]
            state["epoch_times"].append(dt)
            state["b"] = 0
            mtr = trainer.metrics or {}
            loss = {}
            try:
                loss = {k.split("/")[-1]: float(v) for k, v in trainer.label_loss_items(trainer.tloss, prefix="train").items()}
            except Exception:  # noqa: BLE001
                pass
            val_loss = {k.split("/")[-1]: float(v) for k, v in mtr.items() if k.startswith("val/")}
            ball = None
            per_class = {}
            try:
                vm = trainer.validator.metrics
                idx = [int(i) for i in vm.ap_class_index]
                for c, name in enumerate(classes):
                    if c in idx:
                        cp, cr, c50, _ = (float(v) for v in vm.class_result(idx.index(c))[:4])
                        per_class[name] = {"precision": cp, "recall": cr, "map50": c50}
                ball = per_class.get("ball")
            except Exception:  # noqa: BLE001
                pass
            emit(t="epoch", epoch=trainer.epoch + 1, epochs=trainer.epochs, loss=loss, valLoss=val_loss,
                 precision=float(mtr.get("metrics/precision(B)", 0)), recall=float(mtr.get("metrics/recall(B)", 0)),
                 map50=float(mtr.get("metrics/mAP50(B)", 0)), map=float(mtr.get("metrics/mAP50-95(B)", 0)),
                 ball=ball, perClass=per_class, epochTime=round(dt, 1), eta=eta(trainer, 1.0) if trainer.epoch + 1 < trainer.epochs else 0,
                 gpuMemGb=round(torch.cuda.memory_reserved() / 2**30, 2) if torch.cuda.is_available() else None)
            if trainer.stop or trainer.epoch + 1 >= trainer.epochs:
                state["final"] = True
                emit(t="final_eval")

        def on_train_end(trainer):
            res = metrics_of(trainer.validator.metrics, classes)
            try:
                best_epoch = int(trainer.stopper.best_epoch)  # already 1-based (Ultralytics passes epoch + 1)
            except Exception:  # noqa: BLE001
                best_epoch = None
            final = {**res, "epochs": trainer.epoch + 1, "bestEpoch": best_epoch, "durationS": round(time.time() - state["t0"]),
                     "device": device_name, "ultralytics": ultralytics.__version__, "torch": torch.__version__}
            (run / "final.json").write_text(json.dumps(final, ensure_ascii=False, indent=1), encoding="utf-8")
            emit(t="end", **res)

        model.add_callback("on_train_start", on_train_start)
        model.add_callback("on_train_epoch_start", on_train_epoch_start)
        model.add_callback("on_train_batch_end", count_batch)
        model.add_callback("on_train_batch_end", on_train_batch_end)
        model.add_callback("on_fit_epoch_end", on_fit_epoch_end)
        model.add_callback("on_train_end", on_train_end)

        if cfg.get("resume"):
            model.train(resume=True)
        else:
            model.train(
                data=cfg["data"], epochs=q["epochs"], imgsz=q["imgsz"], batch=q["batch"], device=cfg["device"],
                patience=q["patience"], project=cfg["runDir"], name="train", exist_ok=True, plots=False,
                workers=q["workers"], cache=q["cache"], lr0=q["lr0"], optimizer=q["optimizer"], cos_lr=q["cosLr"],
                close_mosaic=q["closeMosaic"], freeze=q["freeze"] or None, fliplr=q["fliplr"], scale=q["scale"],
                mosaic=q["mosaic"], mixup=q["mixup"], copy_paste=q["copyPaste"], seed=q["seed"], amp=q["amp"],
                save_period=-1, val=True, verbose=True,
            )
        return 0
    except Exception as e:  # noqa: BLE001
        tb = traceback.format_exc()
        print(tb, file=sys.stderr, flush=True)
        err = friendly(f"{tb}\n{type(e).__name__}: {e}")
        (run / "error.json").write_text(json.dumps(err, ensure_ascii=False), encoding="utf-8")
        emit(t="error", **err)
        return 1
    finally:
        out.close()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
