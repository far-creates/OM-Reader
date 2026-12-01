"""Centralized, portable user-data location management."""
from __future__ import annotations

import json
import os
import shutil
import sys
from pathlib import Path

# Installed builds are a PyInstaller bundle: code is read-only under _internal, so app files are
# read from the bundle while the user's Data folder lives beside the installed executable.
FROZEN = bool(getattr(sys, "frozen", False))
CODE_DIR = (Path(sys._MEIPASS) / "Code") if FROZEN else Path(__file__).resolve().parent
APP_ROOT = Path(sys.executable).resolve().parent if FROZEN else Path(__file__).resolve().parent.parent
CONFIG_PATH = (APP_ROOT if FROZEN else CODE_DIR) / "data-location.json"
DEFAULT_DATA_DIR = APP_ROOT / "Data"


def get_data_dir() -> Path:
    """Return configured data directory; never silently fall back if it is unavailable."""
    try:
        cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        raw = cfg.get("data_dir") if isinstance(cfg, dict) else None
    except FileNotFoundError:
        raw = None
    except (OSError, ValueError) as exc:
        raise RuntimeError(f"Cannot read data-location.json: {exc}") from exc
    path = Path(raw).expanduser() if raw else DEFAULT_DATA_DIR
    if not path.is_absolute():
        path = (APP_ROOT / path).resolve()
    else:
        path = path.resolve()
    if raw and not path.is_dir():
        raise RuntimeError(f"The configured PDF Reader data folder is unavailable: {path}. Reconnect the drive or restore the folder; the app will not create a new empty data folder.")
    path.mkdir(parents=True, exist_ok=True)
    return path


def set_data_dir(path: Path) -> None:
    path = path.expanduser().resolve()
    path.mkdir(parents=True, exist_ok=True)
    tmp = CONFIG_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps({"data_dir": str(path)}, indent=2), encoding="utf-8")
    os.replace(tmp, CONFIG_PATH)


def migrate_legacy_data() -> None:
    """Move the pre-v2.5 Code/data folder to the portable root Data folder once."""
    legacy = Path(__file__).resolve().parent / "data"
    if legacy.exists() and not DEFAULT_DATA_DIR.exists():
        shutil.move(str(legacy), str(DEFAULT_DATA_DIR))
    elif legacy.exists() and DEFAULT_DATA_DIR.exists():
        shutil.copytree(legacy, DEFAULT_DATA_DIR, dirs_exist_ok=True)
        shutil.rmtree(legacy)
