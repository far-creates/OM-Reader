"""Stations: named folders of PDF files that the whole workspace can open.

A station is stored as its folder path, so PDFs keep working when files inside the
folder are renamed. A missing folder is reported as missing instead of being dropped.
"""
from __future__ import annotations

import json
import os
import uuid
from pathlib import Path

from storage import get_data_dir

MAX_STATIONS = 40
MAX_FILES = 2000


def _store() -> Path:
    return get_data_dir() / "research" / "stations.json"


def _read() -> list[dict]:
    path = _store()
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    items = data.get("stations") if isinstance(data, dict) else None
    if not isinstance(items, list):
        return []
    out = []
    for raw in items:
        if not isinstance(raw, dict):
            continue
        sid, name, folder = raw.get("id"), raw.get("name"), raw.get("path")
        if not isinstance(sid, str) or not isinstance(name, str) or not isinstance(folder, str):
            continue
        out.append({"id": sid[:40], "name": name[:80], "path": folder[:1000],
                    "added_at": str(raw.get("added_at") or "")[:40]})
    return out


def _write(items: list[dict]) -> None:
    path = _store()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps({"stations": items}, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, path)


def _pdfs(folder: Path) -> list[Path]:
    files: list[Path] = []
    for root, dirs, names in os.walk(folder):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for name in sorted(names):
            if name.lower().endswith(".pdf") and not name.startswith("."):
                files.append(Path(root) / name)
                if len(files) >= MAX_FILES:
                    return files
    return files


def _file_row(folder: Path, file: Path) -> dict:
    try:
        stat = file.stat()
    except OSError:
        return {}
    return {
        "path": str(file),
        "name": file.name,
        "rel": file.relative_to(folder).as_posix(),
        "size": stat.st_size,
        "modified": int(stat.st_mtime),
    }


def list_stations() -> list[dict]:
    out = []
    for item in _read():
        folder = Path(item["path"]).expanduser()
        exists = folder.is_dir()
        files = _pdfs(folder) if exists else []
        out.append({**item, "exists": exists, "pdf_count": len(files)})
    return out


def add_station(name, folder) -> dict:
    name = " ".join(str(name or "").split())[:80]
    raw = str(folder or "").strip()
    if not raw:
        raise ValueError("Give the station a folder path.")
    path = Path(raw).expanduser()
    try:
        path = path.resolve()
    except OSError as exc:
        raise ValueError(str(exc)) from exc
    if not path.is_dir():
        raise ValueError("That folder does not exist on this computer.")
    items = _read()
    if len(items) >= MAX_STATIONS:
        raise ValueError(f"The workspace holds up to {MAX_STATIONS} stations.")
    existing = next((s for s in items if s["path"] == str(path)), None)
    if existing:
        return existing
    station = {"id": uuid.uuid4().hex[:24], "name": name or path.name or "Station",
               "path": str(path), "added_at": _now()}
    items.append(station)
    _write(items)
    return station


def delete_station(station_id: str) -> None:
    items = _read()
    kept = [s for s in items if s["id"] != station_id]
    if len(kept) == len(items):
        raise LookupError("That station no longer exists.")
    _write(kept)


def station_files(station_id: str) -> dict:
    item = next((s for s in _read() if s["id"] == station_id), None)
    if item is None:
        raise LookupError("That station no longer exists.")
    folder = Path(item["path"]).expanduser()
    if not folder.is_dir():
        return {"station": item, "files": [], "exists": False}
    files = [_file_row(folder, f) for f in _pdfs(folder)]
    files = [f for f in files if f]
    files.sort(key=lambda f: f["rel"].lower())
    return {"station": item, "files": files, "exists": True}


def all_pdfs() -> list[dict]:
    out = []
    for item in _read():
        folder = Path(item["path"]).expanduser()
        if not folder.is_dir():
            continue
        for file in _pdfs(folder):
            row = _file_row(folder, file)
            if row:
                out.append({**row, "station_id": item["id"], "station_name": item["name"]})
    return out


def resolve_pdf(filename: str) -> str:
    """Find a PDF by file name among the stations, so a memo can open its source."""
    wanted = (filename or "").strip().lower()
    if not wanted:
        return ""
    for row in all_pdfs():
        if row["name"].lower() == wanted:
            return row["path"]
    return ""


def _now() -> str:
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).isoformat(timespec="seconds")
