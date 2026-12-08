"""python -m borregos_vision --data-dir <dir> [--port 4319] [--token <secret>]

The token can also come from the VISION_TOKEN environment variable (preferred: it does not show in the process
list). The service only listens on 127.0.0.1."""
from __future__ import annotations

import argparse
import os

import uvicorn

from .app import create_app


def main() -> None:
    ap = argparse.ArgumentParser(prog="borregos_vision")
    ap.add_argument("--data-dir", required=True)
    ap.add_argument("--port", type=int, default=4319)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--token", default=os.environ.get("VISION_TOKEN"))
    ap.add_argument("--videos-dir", default=os.environ.get("VISION_VIDEOS_DIR"), help="Videoteca folder (<id>.bin files)")
    a = ap.parse_args()
    app = create_app(a.data_dir, a.token, a.videos_dir)
    uvicorn.run(app, host=a.host, port=a.port, log_level="warning", access_log=False)


if __name__ == "__main__":
    main()
