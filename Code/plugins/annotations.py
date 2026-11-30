"""Main-reader page annotations plugin (server side).

Stores freehand pencil, underline, and highlighter strokes drawn directly on
main-reader PDF pages in Data/annotations/<sha1-of-document>.json.
Browser half: static/js/plugins/annotations.js
"""
import json
import math
import os
import re
import threading

from flask import jsonify, request

from storage import get_data_dir

HASH_RE = re.compile(r"[0-9a-f]{40}")
HEX_RE = re.compile(r"#[0-9a-fA-F]{6}")
TOOLS = {"hl", "pen", "ul"}
MAX_PAGES = 10_000
MAX_STROKES_PER_PAGE = 5000
MAX_TOTAL_STROKES = 40_000
MAX_POINTS = 4000

_write_lock = threading.Lock()


def _data_dir():
    return get_data_dir() / "annotations"


def _path(doc_hash: str):
    return _data_dir() / f"{doc_hash}.json" if HASH_RE.fullmatch(doc_hash) else None


def _num(v, lo=-math.inf, hi=math.inf, default=None):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        return default
    return min(hi, max(lo, float(v)))


def _clean_stroke(s):
    if not isinstance(s, dict) or s.get("t") not in TOOLS:
        return None
    color = s.get("c")
    pts = s.get("p")
    if not isinstance(color, str) or not HEX_RE.fullmatch(color):
        return None
    if not isinstance(pts, list) or not 1 <= len(pts) <= MAX_POINTS:
        return None
    clean = []
    for p in pts:
        if not isinstance(p, list) or len(p) != 2:
            return None
        x, y = _num(p[0], 0, 1), _num(p[1], 0, 1)
        if x is None or y is None:
            return None
        clean.append([round(x, 5), round(y, 5)])
    return {"t": s["t"], "c": color, "w": round(_num(s.get("w"), 0.1, 80, 2.0), 2), "p": clean}


def _clean_pages(raw):
    if not isinstance(raw, dict) or len(raw) > MAX_PAGES:
        return None
    out = {}
    total = 0
    for k, strokes in raw.items():
        if not isinstance(k, str) or not k.isdigit() or int(k) < 1:
            return None
        if not isinstance(strokes, list) or len(strokes) > MAX_STROKES_PER_PAGE:
            return None
        cleaned = []
        for s in strokes:
            cs = _clean_stroke(s)
            if cs is None:
                return None
            cleaned.append(cs)
        total += len(cleaned)
        if total > MAX_TOTAL_STROKES:
            return None
        if cleaned:
            out[str(int(k))] = cleaned
    return out


def register(app, svc):
    @app.get("/api/annotations/<doc_hash>")
    def get_annotations(doc_hash):
        path = _path(doc_hash)
        if path is None:
            return jsonify(error="Invalid document ID.", code="bad_hash"), 400
        try:
            raw = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
            pages = _clean_pages(raw.get("pages") if isinstance(raw, dict) else {})
        except (OSError, ValueError):
            pages = {}
        return jsonify(pages=pages or {})

    @app.put("/api/annotations/<doc_hash>")
    def put_annotations(doc_hash):
        path = _path(doc_hash)
        pages = _clean_pages((request.get_json(silent=True) or {}).get("pages"))
        if path is None or pages is None:
            return jsonify(error="Invalid request.", code="bad_request"), 400
        with _write_lock:
            if pages:
                _data_dir().mkdir(parents=True, exist_ok=True)
                tmp = path.with_suffix(".tmp")
                tmp.write_text(
                    json.dumps({"pages": pages}, ensure_ascii=False, separators=(",", ":")),
                    encoding="utf-8",
                )
                os.replace(tmp, path)
            else:
                path.unlink(missing_ok=True)
        return jsonify(ok=True, page_count=len(pages))
