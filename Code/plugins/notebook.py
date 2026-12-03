"""Notebook plugin (server side): note files independent of PDFs.

Unlike the earlier notes, which were tied to one PDF, each "notebook" is a separate file at
data/notebooks/<id>.json and can hold clips from several different PDFs;
each clip carries its source file name and page number (and optional emoji + document anchor pin).
The Markdown export is also built here so a notebook is a standalone, portable file.
Browser half: static/js/plugins/notebook.js
"""
import json
import math
import os
import re
import threading
import time
import uuid
from urllib.parse import quote

from flask import Response, jsonify, request
from storage import get_data_dir


def _data_dir():
    return get_data_dir() / "notebooks"


ID_RE = re.compile(r"[0-9a-f]{32}")
HASH_RE = re.compile(r"[0-9a-f]{40}")
COLORS = {"yellow", "pink", "green", "blue"}
MAX_CLIPS, MAX_TEXT, MAX_NAME, MAX_TITLE, MAX_EMOJI = 5000, 50_000, 80, 160, 16

_write_lock = threading.Lock()


def _path(nb_id: str):
    # only a 32-character hex id, so nobody can reach other paths
    return _data_dir() / f"{nb_id}.json" if ID_RE.fullmatch(nb_id) else None


def _name(raw) -> str:
    name = " ".join(str(raw or "").split())[:MAX_NAME]
    return name or "Notebook"


def _clean_anchor(raw):
    if not isinstance(raw, list) or len(raw) != 2:
        return None
    vals = []
    for v in raw:
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
            return None
        vals.append(round(min(1.0, max(0.0, float(v))), 5))
    return vals


def _clean_clip(c):
    if not isinstance(c, dict):
        return None
    page, created = c.get("page"), c.get("created")
    doc_hash = c.get("hash")
    return {
        "id": str(c.get("id", ""))[:64],
        "emoji": str(c.get("emoji") or "").strip()[:MAX_EMOJI],
        "title": " ".join(str(c.get("title") or "").split())[:MAX_TITLE],
        "text": str(c.get("text", ""))[:MAX_TEXT],
        "color": c.get("color") if c.get("color") in COLORS else "yellow",
        "file": str(c.get("file") or "")[:300],
        "hash": doc_hash if isinstance(doc_hash, str) and HASH_RE.fullmatch(doc_hash) else "",
        "page": page if isinstance(page, int) and not isinstance(page, bool) and page >= 1 else None,
        "anchor": _clean_anchor(c.get("anchor")),
        "created": created if isinstance(created, (int, float)) else 0,
    }


def _clean_clips(raw):
    """Validates browser input and converts it to a fixed format; malformed input -> None."""
    if not isinstance(raw, list) or len(raw) > MAX_CLIPS:
        return None
    clips = []
    for c in raw:
        cleaned = _clean_clip(c)
        if cleaned is None:
            return None
        clips.append(cleaned)
    return clips


def _read(nb_id: str):
    path = _path(nb_id)
    if path is None or not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    return {
        "id": nb_id,
        "name": _name(data.get("name")),
        "created": data.get("created", 0),
        "updated": data.get("updated", 0),
        "clips": _clean_clips(data.get("clips")) or [],
    }


def _write(nb: dict) -> None:
    _data_dir().mkdir(parents=True, exist_ok=True)
    path = _path(nb["id"])
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(nb, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, path)                       # atomic replace; no half-written files remain


def _summary(nb: dict) -> dict:
    return {"id": nb["id"], "name": nb["name"], "count": len(nb["clips"]), "updated": nb["updated"]}


def all_clips() -> list[dict]:
    """Every clip in every notebook, for the workspace-wide memo canvas."""
    out = []
    if not _data_dir().exists():
        return out
    for path in sorted(_data_dir().glob("*.json")):
        nb = _read(path.stem)
        if not nb:
            continue
        for clip in nb["clips"]:
            out.append({**clip, "notebookId": nb["id"], "notebookName": nb["name"]})
    return out


def to_markdown(nb: dict) -> str:
    """Converts a notebook to Markdown: each clip becomes a blockquote plus a reference line."""
    out = [f"# {nb['name']}", ""]
    for c in nb["clips"]:
        emoji = (c.get("emoji") or "").strip()
        title = (c.get("title") or "").strip()
        heading = " ".join(x for x in (emoji, title) if x)
        text = c["text"].strip()
        if not text and not heading:
            continue
        if heading:
            out.extend([f"### {heading}", ""])
        if text:
            out.extend(f"> {line}".rstrip() for line in text.splitlines())
        ref = " — ".join(x for x in (
            f"*{c['file']}*" if c["file"] else "",
            f"page {c['page']}" if c["page"] else "",
        ) if x)
        if ref:
            out.extend(["", f"— {ref}"])
        out.extend(["", "---", ""])
    return "\n".join(out).rstrip() + "\n"


def register(app, svc):
    @app.get("/api/notebooks")
    def list_notebooks():
        items = []
        if _data_dir().exists():
            for p in _data_dir().glob("*.json"):
                nb = _read(p.stem)
                if nb:
                    items.append(_summary(nb))
        items.sort(key=lambda s: s["updated"], reverse=True)
        return jsonify(notebooks=items)

    @app.post("/api/notebooks")
    def create_notebook():
        body = request.get_json(silent=True) or {}
        now = int(time.time() * 1000)
        nb = {"id": uuid.uuid4().hex, "name": _name(body.get("name")), "created": now, "updated": now, "clips": []}
        with _write_lock:
            _write(nb)
        return jsonify(nb), 201

    @app.get("/api/notebooks/pins/<doc_hash>")
    def list_doc_pins(doc_hash):
        """Return all pinned document notes for a given PDF hash across all notebooks."""
        if not HASH_RE.fullmatch(doc_hash):
            return jsonify(error="Invalid document ID.", code="bad_hash"), 400
        pins = []
        if _data_dir().exists():
            for p in sorted(_data_dir().glob("*.json")):
                nb = _read(p.stem)
                if not nb:
                    continue
                for c in nb["clips"]:
                    if c.get("hash") == doc_hash and c.get("anchor") and c.get("page"):
                        pins.append({
                            "notebookId": nb["id"],
                            "notebookName": nb["name"],
                            "clip": c,
                        })
        return jsonify(pins=pins)

    @app.get("/api/notebooks/<nb_id>")
    def get_notebook(nb_id):
        nb = _read(nb_id)
        if nb is None:
            return jsonify(error="Notebook not found.", code="not_found"), 404
        return jsonify(nb)

    @app.put("/api/notebooks/<nb_id>")
    def put_notebook(nb_id):
        body = request.get_json(silent=True) or {}
        clips = _clean_clips(body.get("clips"))
        if _path(nb_id) is None or clips is None:
            return jsonify(error="Invalid request.", code="bad_request"), 400
        with _write_lock:
            nb = _read(nb_id)
            if nb is None:
                return jsonify(error="Notebook not found.", code="not_found"), 404
            nb["clips"] = clips
            if "name" in body:
                nb["name"] = _name(body["name"])
            nb["updated"] = int(time.time() * 1000)
            _write(nb)
        return jsonify(ok=True, count=len(clips), name=nb["name"])

    @app.post("/api/notebooks/<nb_id>/clip")
    def upsert_clip(nb_id):
        """Create or update a single clip in a notebook, optionally moving it from another notebook."""
        body = request.get_json(silent=True) or {}
        clip = _clean_clip(body.get("clip"))
        from_nb_id = body.get("from_notebook_id")
        if _path(nb_id) is None or clip is None:
            return jsonify(error="Invalid request.", code="bad_request"), 400
        if not clip["id"]:
            clip["id"] = uuid.uuid4().hex
        if not clip["created"]:
            clip["created"] = int(time.time() * 1000)
        now = int(time.time() * 1000)
        with _write_lock:
            target = _read(nb_id)
            if target is None:
                return jsonify(error="Notebook not found.", code="not_found"), 404
            # Remove from previous notebook if moved
            if isinstance(from_nb_id, str) and from_nb_id != nb_id and _path(from_nb_id) is not None:
                src = _read(from_nb_id)
                if src is not None:
                    before = len(src["clips"])
                    src["clips"] = [c for c in src["clips"] if c["id"] != clip["id"]]
                    if len(src["clips"]) != before:
                        src["updated"] = now
                        _write(src)
            idx = next((i for i, c in enumerate(target["clips"]) if c["id"] == clip["id"]), None)
            if idx is None:
                if len(target["clips"]) >= MAX_CLIPS:
                    return jsonify(error="Notebook is full.", code="limit"), 400
                target["clips"].append(clip)
            else:
                target["clips"][idx] = clip
            target["updated"] = now
            _write(target)
        return jsonify(ok=True, clip=clip, notebookId=target["id"], notebookName=target["name"], count=len(target["clips"]))

    @app.delete("/api/notebooks/<nb_id>/clip/<clip_id>")
    def delete_clip(nb_id, clip_id):
        if _path(nb_id) is None or not clip_id or len(clip_id) > 64:
            return jsonify(error="Invalid request.", code="bad_request"), 400
        with _write_lock:
            target = _read(nb_id)
            if target is None:
                return jsonify(error="Notebook not found.", code="not_found"), 404
            target["clips"] = [c for c in target["clips"] if c["id"] != clip_id]
            target["updated"] = int(time.time() * 1000)
            _write(target)
        return jsonify(ok=True, count=len(target["clips"]))

    @app.delete("/api/notebooks/<nb_id>")
    def delete_notebook(nb_id):
        path = _path(nb_id)
        if path is None:
            return jsonify(error="Invalid request.", code="bad_request"), 400
        with _write_lock:
            path.unlink(missing_ok=True)
        return jsonify(ok=True)

    @app.get("/api/notebooks/<nb_id>/export.md")
    def export_notebook(nb_id):
        nb = _read(nb_id)
        if nb is None:
            return jsonify(error="Notebook not found.", code="not_found"), 404
        filename = re.sub(r'[\\/:*?"<>|]+', "_", nb["name"]) + ".md"
        return Response(
            to_markdown(nb), mimetype="text/markdown; charset=utf-8",
            headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"},
        )
