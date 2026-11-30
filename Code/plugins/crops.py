""""Crop and focus" plugin (server side).

Three jobs:
  1) render only one region of a page (clip.png), so focus mode can show a sharp image of just that region
  2) extract the text of that region (rect-text), to send to the notebook
  3) store crops (rectangle + note + strokes + color) for each PDF in data/crops/<sha1-of-document>.json
     i.e. crops are tied to the file's content and survive renames or moves of the file.
Browser half: static/js/plugins/crops.js

Rectangle coordinates: unit is points, in the same coordinate system as the page sizes returned by info() (after page rotation).
"""
import json
import math
import os
import re
import threading
from pathlib import Path

from flask import Response, jsonify, request

from pdf_service import pymupdf
from storage import get_data_dir

def _data_dir():
    return get_data_dir() / "crops"
HASH_RE = re.compile(r"[0-9a-f]{40}")
HEX_RE = re.compile(r"#[0-9a-fA-F]{6}")
TINTS = {"white", "cream", "green", "blue", "gray", "night"}
COLORS = {"yellow", "pink", "green", "blue"}
TOOLS = {"hl", "pen", "ul"}
MAX_CROPS, MAX_TEXT, MAX_STROKES, MAX_POINTS = 2000, 50_000, 3000, 4000
MAX_CHAT = 200                    # maximum number of Gemini chat messages per crop
ROLES = {"user", "model"}
MODEL_RE = re.compile(r"[A-Za-z0-9._-]{1,80}")
MAX_PIXELS = 36_000_000          # upper limit on the output image size, to avoid running out of memory

_write_lock = threading.Lock()


# ----------------------------------------------------------------- Helpers
def _path(doc_hash: str):
    # only a 40-character hex hash, so nobody can reach other paths
    return _data_dir() / f"{doc_hash}.json" if HASH_RE.fullmatch(doc_hash) else None


def _num(v, lo=-math.inf, hi=math.inf, default=None):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        return default
    return min(hi, max(lo, float(v)))


def _clean_rect(raw):
    if not isinstance(raw, list) or len(raw) != 4:
        return None
    vals = [_num(v, -1e5, 1e5) for v in raw]
    if None in vals:
        return None
    x0, y0, x1, y1 = vals
    if x1 - x0 < 1 or y1 - y0 < 1:
        return None
    return [round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)]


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


def _clean_chat(raw):
    """Gemini chat of a crop: [{r: user|model, t: text, m: model name (optional)}]; malformed input → None."""
    if raw is None:
        return []
    if not isinstance(raw, list) or len(raw) > MAX_CHAT:
        return None
    out = []
    for m in raw:
        if not isinstance(m, dict) or m.get("r") not in ROLES or not isinstance(m.get("t"), str):
            return None
        item = {"r": m["r"], "t": m["t"][:MAX_TEXT]}
        if isinstance(m.get("m"), str) and MODEL_RE.fullmatch(m["m"]):
            item["m"] = m["m"]
        out.append(item)
    return out


def _clean_crops(raw):
    """Validates browser input and converts it to a fixed format; malformed input → None."""
    if not isinstance(raw, list) or len(raw) > MAX_CROPS:
        return None
    crops = []
    for c in raw:
        if not isinstance(c, dict):
            return None
        page, rect, strokes = c.get("page"), _clean_rect(c.get("rect")), c.get("strokes", [])
        if isinstance(page, bool) or not isinstance(page, int) or page < 1 or rect is None:
            return None
        if not isinstance(strokes, list) or len(strokes) > MAX_STROKES:
            return None
        cleaned = [_clean_stroke(s) for s in strokes]
        if None in cleaned:
            return None
        chat = _clean_chat(c.get("chat"))
        if chat is None:
            return None
        crops.append({
            "id": str(c.get("id", ""))[:64],
            "page": page,
            "rect": rect,
            "title": " ".join(str(c.get("title") or "").split())[:120],
            "emoji": str(c.get("emoji") or "").strip()[:16],
            "note": str(c.get("note", ""))[:MAX_TEXT],
            "tint": c.get("tint") if c.get("tint") in TINTS else "white",
            "color": c.get("color") if c.get("color") in COLORS else "yellow",
            "strokes": cleaned,
            "chat": chat,
            "created": _num(c.get("created"), 0, default=0),
            "updated": _num(c.get("updated"), 0, default=0),
        })
    return crops


def _rect_args():
    vals = [request.args.get(k, type=float) for k in ("x0", "y0", "x1", "y1")]
    if None in vals or not all(math.isfinite(v) for v in vals):
        return None
    return pymupdf.Rect(*vals).normalize()


# ----------------------------------------------------------------- Routes
def register(app, svc):
    @app.get("/api/doc/<doc_id>/page/<int:n>/clip.png")
    def clip_png(doc_id, n):
        want = _rect_args()
        scale = min(max(request.args.get("scale", 1.0, type=float), 0.1), 8.0)
        with svc.use(doc_id) as doc:
            page = svc.page(doc, n)
            rect = want & page.rect if want is not None else None
            if rect is None or rect.is_empty or rect.width < 1 or rect.height < 1:
                return jsonify(error="The selected region is invalid.", code="bad_rect"), 400
            pixels = rect.width * rect.height * scale * scale
            if pixels > MAX_PIXELS:
                scale *= math.sqrt(MAX_PIXELS / pixels)
            pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), clip=rect, alpha=False)
            data = pix.tobytes("png")
        return Response(data, mimetype="image/png", headers={"Cache-Control": "private, max-age=3600"})

    @app.get("/api/doc/<doc_id>/page/<int:n>/rect-text")
    def rect_text(doc_id, n):
        want = _rect_args()
        if want is None:
            return jsonify(error="The selected region is invalid.", code="bad_rect"), 400
        with svc.use(doc_id) as doc:
            page = svc.page(doc, n)
            # text extraction is done in the "unrotated" coordinate system
            clip = want * page.derotation_matrix if page.rotation else want
            text = page.get_text("text", clip=clip.normalize(), sort=True)
        return jsonify(text=text.strip())

    @app.get("/api/crops/<doc_hash>")
    def get_crops(doc_hash):
        path = _path(doc_hash)
        if path is None:
            return jsonify(error="Invalid document ID.", code="bad_hash"), 400
        try:
            crops = _clean_crops(json.loads(path.read_text(encoding="utf-8"))) if path.exists() else []
        except (OSError, ValueError):
            crops = []
        return jsonify(crops=crops or [])

    @app.put("/api/crops/<doc_hash>")
    def put_crops(doc_hash):
        path = _path(doc_hash)
        crops = _clean_crops((request.get_json(silent=True) or {}).get("crops"))
        if path is None or crops is None:
            return jsonify(error="Invalid request.", code="bad_request"), 400
        with _write_lock:
            if crops:
                _data_dir().mkdir(parents=True, exist_ok=True)
                tmp = path.with_suffix(".tmp")
                tmp.write_text(json.dumps(crops, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
                os.replace(tmp, path)             # atomic replace; no half-written files remain
            else:
                path.unlink(missing_ok=True)
        return jsonify(ok=True, count=len(crops))
