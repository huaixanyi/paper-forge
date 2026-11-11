"""Standalone entrypoint for the PAPERFORGE FastAPI Backend Server."""
from __future__ import annotations

import os
import sys
from pathlib import Path

import uvicorn

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


def main() -> None:
    host = os.environ.get("PAPERFORGE_BACKEND_HOST", "127.0.0.1")
    port = int(os.environ.get("PAPERFORGE_BACKEND_PORT", "8000"))
    uvicorn.run("app.main:app", host=host, port=port, reload=False)


if __name__ == "__main__":
    main()
