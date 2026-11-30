"""Pomodoro Tracker plugin (server side) — OM PDF Reader v3.0.1.

Stores fully customizable categories (categories.json), user-defined Pomo Types (types.json),
recorded reading sessions (sessions.json), and preferences (prefs.json) inside Data/pomodoro/.
Starter categories (Fruits, Vegetables, Cookies & Treats, Flowers, Animals) are seeded ONLY
on first launch and can be freely renamed, edited, expanded, deleted, or supplemented with
your own categories.
Browser half: static/js/plugins/pomodoro.js
"""
from __future__ import annotations

import csv
import io
import json
import os
import re
import threading
import time
import uuid
from datetime import datetime

from flask import Response, jsonify, request

from storage import get_data_dir

_write_lock = threading.Lock()

HASH_RE = re.compile(r"[0-9a-f]{40}")
HEX_RE = re.compile(r"#[0-9a-fA-F]{6}")
ID_RE = re.compile(r"[A-Za-z0-9_-]{1,64}")
DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")

MAX_CATEGORIES = 100
MAX_CAT_EMOJIS = 48
MAX_TYPES = 120
MAX_SESSIONS = 25_000
MAX_NAME = 80
MAX_EMOJI = 16
MAX_NOTE = 1000
MAX_FILENAME = 300

# Editable starter categories seeded ONLY when Data/pomodoro/categories.json does not exist yet.
STARTER_CATEGORIES = [
    {
        "id": "fruits",
        "label": "Fruits",
        "icon": "🍅",
        "emojis": ["🍅", "🍎", "🍓", "🍊", "🍋", "🍉", "🍇", "🍑", "🍒", "🍐", "🥝", "🥭", "🍍", "🫐", "🍌", "🥥"],
    },
    {
        "id": "vegetables",
        "label": "Vegetables",
        "icon": "🥕",
        "emojis": ["🥕", "🥦", "🌽", "🫑", "🥒", "🍆", "🥑", "🧄", "🧅", "🥔", "🍠", "🥬", "🍄", "🫛", "🌶️", "🫘"],
    },
    {
        "id": "cookies",
        "label": "Cookies & Treats",
        "icon": "🍪",
        "emojis": ["🍪", "🧁", "🍩", "🍰", "🥐", "🥨", "🧇", "🥞", "🥧", "🍫", "🍬", "🍡", "🍮", "🍯", "🥯", "🥖"],
    },
    {
        "id": "flowers",
        "label": "Flowers",
        "icon": "🌸",
        "emojis": ["🌸", "🌻", "🌹", "🌷", "🌺", "🌼", "🪷", "🪻", "💐", "🌿", "🍀", "🪴", "🌵", "🍁", "🌱", "🌾"],
    },
    {
        "id": "animals",
        "label": "Animals",
        "icon": "🦉",
        "emojis": ["🐱", "🐶", "🦊", "🐼", "🐨", "🦉", "🐝", "🦋", "🐢", "🐙", "🐳", "🐧", "🐰", "🐻", "🦁", "🦄"],
    },
]

# Editable starter topics seeded ONLY when Data/pomodoro/types.json does not exist yet.
DEFAULT_TYPES = [
    {
        "id": "pomo-deep-reading",
        "name": "Deep Reading",
        "category": "fruits",
        "emoji": "🍅",
        "color": "#d94f3d",
        "defaultMinutes": 25,
        "breakMinutes": 5,
    },
    {
        "id": "pomo-stem-tech",
        "name": "STEM & Technical",
        "category": "vegetables",
        "emoji": "🥦",
        "color": "#2f9e5b",
        "defaultMinutes": 45,
        "breakMinutes": 10,
    },
    {
        "id": "pomo-light-study",
        "name": "Light Study / Review",
        "category": "cookies",
        "emoji": "🍪",
        "color": "#c97a2b",
        "defaultMinutes": 15,
        "breakMinutes": 5,
    },
    {
        "id": "pomo-literature",
        "name": "Literature & Arts",
        "category": "flowers",
        "emoji": "🌸",
        "color": "#d65a8a",
        "defaultMinutes": 25,
        "breakMinutes": 5,
    },
    {
        "id": "pomo-research",
        "name": "Research & Papers",
        "category": "animals",
        "emoji": "🦉",
        "color": "#4f6fd8",
        "defaultMinutes": 30,
        "breakMinutes": 5,
    },
]

DEFAULT_PREFS = {
    "chime": True,
    "autoBreak": False,
    "dailyGoal": 4,
    "lastTypeId": "pomo-deep-reading",
    "docTypes": {},
}


def _data_dir():
    return get_data_dir() / "pomodoro"


def _categories_path():
    return _data_dir() / "categories.json"


def _types_path():
    return _data_dir() / "types.json"


def _sessions_path():
    return _data_dir() / "sessions.json"


def _prefs_path():
    return _data_dir() / "prefs.json"


def _atomic_write(path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def _int_clamp(val, lo: int, hi: int, default: int) -> int:
    if isinstance(val, bool):
        return default
    try:
        n = int(round(float(val)))
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, n))


def _clean_category(raw, existing_id: str | None = None):
    if not isinstance(raw, dict):
        return None
    label = " ".join(str(raw.get("label") or raw.get("name") or "").split())[:MAX_NAME]
    if not label:
        return None
    icon = str(raw.get("icon") or "").strip()[:MAX_EMOJI] or "🏷️"
    raw_emojis = raw.get("emojis")
    emojis = []
    if isinstance(raw_emojis, list):
        seen = set()
        for em in raw_emojis:
            s = str(em or "").strip()[:MAX_EMOJI]
            if s and s not in seen:
                seen.add(s)
                emojis.append(s)
                if len(emojis) >= MAX_CAT_EMOJIS:
                    break
    if not emojis:
        emojis = [icon]
    cid = existing_id or str(raw.get("id") or "").strip()
    if not cid or not ID_RE.fullmatch(cid):
        cid = f"cat-{uuid.uuid4().hex[:10]}"
    return {
        "id": cid,
        "label": label,
        "icon": icon,
        "emojis": emojis,
    }


def _load_categories() -> list[dict]:
    path = _categories_path()
    if not path.exists():
        cats = [
            {"id": c["id"], "label": c["label"], "icon": c["icon"], "emojis": list(c["emojis"])}
            for c in STARTER_CATEGORIES
        ]
        _atomic_write(path, cats)
        return cats
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, list):
            raise ValueError("categories.json must be a list")
        cleaned = []
        seen = set()
        for item in raw:
            cc = _clean_category(item)
            if cc and cc["id"] not in seen:
                seen.add(cc["id"])
                cleaned.append(cc)
        return cleaned
    except (OSError, ValueError):
        return []


def _clean_cat_id(raw) -> str:
    val = str(raw or "").strip()
    if not val:
        return ""
    return val if ID_RE.fullmatch(val) else ""


def _clean_type(raw, existing_id: str | None = None, cats_by_id: dict[str, dict] | None = None):
    if not isinstance(raw, dict):
        return None
    name = " ".join(str(raw.get("name") or "").split())[:MAX_NAME]
    if not name:
        return None
    cat = _clean_cat_id(raw.get("category"))
    cat_icon = cats_by_id[cat]["icon"] if (cats_by_id and cat in cats_by_id) else "🍅"
    emoji = str(raw.get("emoji") or "").strip()[:MAX_EMOJI] or cat_icon
    color = str(raw.get("color") or "#d94f3d").strip()
    if not HEX_RE.fullmatch(color):
        color = "#d94f3d"
    tid = existing_id or str(raw.get("id") or "").strip()
    if not tid or not ID_RE.fullmatch(tid):
        tid = f"pomo-{uuid.uuid4().hex[:12]}"
    return {
        "id": tid,
        "name": name,
        "category": cat,
        "emoji": emoji,
        "color": color.lower(),
        "defaultMinutes": _int_clamp(raw.get("defaultMinutes"), 1, 180, 25),
        "breakMinutes": _int_clamp(raw.get("breakMinutes"), 0, 60, 5),
    }


def _load_types(cats_by_id: dict[str, dict] | None = None) -> list[dict]:
    path = _types_path()
    if not path.exists():
        types = [dict(t) for t in DEFAULT_TYPES]
        _atomic_write(path, types)
        return types
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, list):
            raise ValueError("types.json must be a list")
        cleaned = []
        seen = set()
        for item in raw:
            ct = _clean_type(item, cats_by_id=cats_by_id)
            if ct and ct["id"] not in seen:
                seen.add(ct["id"])
                cleaned.append(ct)
        return cleaned
    except (OSError, ValueError):
        return []


def _clean_session(
    raw,
    types_by_id: dict[str, dict] | None = None,
    cats_by_id: dict[str, dict] | None = None,
    existing_id: str | None = None,
):
    if not isinstance(raw, dict):
        return None
    types_by_id = types_by_id or {}
    cats_by_id = cats_by_id or {}
    now_ms = int(time.time() * 1000)

    sid = existing_id or str(raw.get("id") or "").strip()
    if not sid or not ID_RE.fullmatch(sid):
        sid = f"ses-{uuid.uuid4().hex[:16]}"

    type_id = str(raw.get("typeId") or "").strip()[:64]
    tinfo = types_by_id.get(type_id)

    type_name = " ".join(str(raw.get("typeName") or (tinfo["name"] if tinfo else "Focus")).split())[:MAX_NAME] or "Focus"
    if "typeCategory" in raw:
        type_cat = _clean_cat_id(raw.get("typeCategory"))
    else:
        type_cat = tinfo["category"] if tinfo else ""
    cat_info = cats_by_id.get(type_cat) if type_cat else None
    type_cat_label = " ".join(
        str(raw.get("typeCategoryLabel") or (cat_info["label"] if cat_info else "")).split()
    )[:MAX_NAME]

    type_emoji = str(raw.get("typeEmoji") or (tinfo["emoji"] if tinfo else "🍅")).strip()[:MAX_EMOJI] or "🍅"
    type_color = str(raw.get("typeColor") or (tinfo["color"] if tinfo else "#d94f3d")).strip()
    if not HEX_RE.fullmatch(type_color):
        type_color = "#d94f3d"

    duration_sec = _int_clamp(raw.get("durationSec"), 60, 12 * 3600, 25 * 60)
    planned_sec = _int_clamp(raw.get("plannedSec"), 60, 12 * 3600, duration_sec)

    ended_at = raw.get("endedAt")
    if isinstance(ended_at, bool) or not isinstance(ended_at, (int, float)) or ended_at <= 0:
        ended_at = now_ms
    else:
        ended_at = int(ended_at)

    started_at = raw.get("startedAt")
    if isinstance(started_at, bool) or not isinstance(started_at, (int, float)) or started_at <= 0:
        started_at = max(0, ended_at - duration_sec * 1000)
    else:
        started_at = int(started_at)

    date_str = str(raw.get("date") or "").strip()
    if not DATE_RE.fullmatch(date_str):
        date_str = datetime.fromtimestamp(ended_at / 1000).strftime("%Y-%m-%d")

    doc_hash = raw.get("docHash")
    doc_hash = doc_hash if isinstance(doc_hash, str) and HASH_RE.fullmatch(doc_hash) else ""
    doc_name = " ".join(str(raw.get("docName") or "").split())[:MAX_FILENAME]

    start_page = raw.get("startPage")
    start_page = int(start_page) if isinstance(start_page, int) and not isinstance(start_page, bool) and start_page >= 1 else None
    end_page = raw.get("endPage")
    end_page = int(end_page) if isinstance(end_page, int) and not isinstance(end_page, bool) and end_page >= 1 else None

    status = str(raw.get("status") or "completed").strip().lower()
    if status not in {"completed", "partial", "manual"}:
        status = "completed"

    note = str(raw.get("note") or "").strip()[:MAX_NOTE]

    return {
        "id": sid,
        "typeId": type_id,
        "typeName": type_name,
        "typeCategory": type_cat,
        "typeCategoryLabel": type_cat_label,
        "typeEmoji": type_emoji,
        "typeColor": type_color.lower(),
        "docHash": doc_hash,
        "docName": doc_name,
        "startPage": start_page,
        "endPage": end_page,
        "plannedSec": planned_sec,
        "durationSec": duration_sec,
        "startedAt": started_at,
        "endedAt": ended_at,
        "date": date_str,
        "status": status,
        "note": note,
    }


def _load_sessions(cats_by_id: dict[str, dict] | None = None) -> list[dict]:
    path = _sessions_path()
    if not path.exists():
        return []
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, list):
            return []
        out = []
        for item in raw:
            cs = _clean_session(item, cats_by_id=cats_by_id)
            if cs:
                out.append(cs)
        out.sort(key=lambda s: s["endedAt"], reverse=True)
        return out
    except (OSError, ValueError):
        return []


def _load_prefs() -> dict:
    path = _prefs_path()
    prefs = dict(DEFAULT_PREFS)
    prefs["docTypes"] = {}
    if not path.exists():
        return prefs
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            return prefs
        if isinstance(raw.get("chime"), bool):
            prefs["chime"] = raw["chime"]
        if isinstance(raw.get("autoBreak"), bool):
            prefs["autoBreak"] = raw["autoBreak"]
        prefs["dailyGoal"] = _int_clamp(raw.get("dailyGoal"), 1, 40, DEFAULT_PREFS["dailyGoal"])
        if isinstance(raw.get("lastTypeId"), str) and ID_RE.fullmatch(raw["lastTypeId"]):
            prefs["lastTypeId"] = raw["lastTypeId"]
        if isinstance(raw.get("docTypes"), dict):
            clean_map = {}
            for k, v in raw["docTypes"].items():
                if isinstance(k, str) and HASH_RE.fullmatch(k) and isinstance(v, str) and ID_RE.fullmatch(v):
                    clean_map[k] = v
            prefs["docTypes"] = clean_map
    except (OSError, ValueError):
        pass
    return prefs


def register(app, svc):
    @app.get("/api/pomodoro/state")
    def pomodoro_state():
        with _write_lock:
            categories = _load_categories()
            cats_by_id = {c["id"]: c for c in categories}
            types = _load_types(cats_by_id)
            sessions = _load_sessions(cats_by_id)
            prefs = _load_prefs()
        return jsonify(types=types, sessions=sessions, prefs=prefs, categories=categories)

    # ------------------------------------------------------------ Categories (fully open)
    @app.post("/api/pomodoro/categories")
    def pomodoro_create_category():
        body = request.get_json(silent=True) or {}
        with _write_lock:
            categories = _load_categories()
            if len(categories) >= MAX_CATEGORIES:
                return jsonify(error="Maximum number of categories reached.", code="limit"), 400
            item = _clean_category(body)
            if item is None:
                return jsonify(error="Enter a valid category name.", code="bad_request"), 400
            if any(c["id"] == item["id"] for c in categories):
                item["id"] = f"cat-{uuid.uuid4().hex[:10]}"
            categories.append(item)
            _atomic_write(_categories_path(), categories)
        return jsonify(category=item, categories=categories), 201

    @app.put("/api/pomodoro/categories/<cat_id>")
    def pomodoro_update_category(cat_id):
        if not ID_RE.fullmatch(cat_id):
            return jsonify(error="Invalid category ID.", code="bad_request"), 400
        body = request.get_json(silent=True) or {}
        with _write_lock:
            categories = _load_categories()
            idx = next((i for i, c in enumerate(categories) if c["id"] == cat_id), None)
            if idx is None:
                return jsonify(error="Category not found.", code="not_found"), 404
            updated = _clean_category(body, existing_id=cat_id)
            if updated is None:
                return jsonify(error="Enter a valid category name.", code="bad_request"), 400
            categories[idx] = updated
            _atomic_write(_categories_path(), categories)
        return jsonify(category=updated, categories=categories)

    @app.delete("/api/pomodoro/categories/<cat_id>")
    def pomodoro_delete_category(cat_id):
        if not ID_RE.fullmatch(cat_id):
            return jsonify(error="Invalid category ID.", code="bad_request"), 400
        with _write_lock:
            categories = _load_categories()
            remaining = [c for c in categories if c["id"] != cat_id]
            if len(remaining) == len(categories):
                return jsonify(error="Category not found.", code="not_found"), 404
            _atomic_write(_categories_path(), remaining)
            # Detach deleted category from active Pomo Types cleanly (they become uncategorized).
            cats_by_id = {c["id"]: c for c in remaining}
            types = _load_types(cats_by_id)
            changed = False
            for t in types:
                if t.get("category") == cat_id:
                    t["category"] = ""
                    changed = True
            if changed:
                _atomic_write(_types_path(), types)
        return jsonify(ok=True, categories=remaining, types=types)

    @app.post("/api/pomodoro/categories/restore-defaults")
    def pomodoro_restore_default_categories():
        with _write_lock:
            categories = _load_categories()
            existing_ids = {c["id"] for c in categories}
            added = 0
            for starter in STARTER_CATEGORIES:
                if starter["id"] not in existing_ids and len(categories) < MAX_CATEGORIES:
                    categories.append({
                        "id": starter["id"],
                        "label": starter["label"],
                        "icon": starter["icon"],
                        "emojis": list(starter["emojis"]),
                    })
                    added += 1
            _atomic_write(_categories_path(), categories)
        return jsonify(ok=True, added=added, categories=categories)

    # ------------------------------------------------------------ Pomo Types
    @app.post("/api/pomodoro/types")
    def pomodoro_create_type():
        body = request.get_json(silent=True) or {}
        with _write_lock:
            cats_by_id = {c["id"]: c for c in _load_categories()}
            types = _load_types(cats_by_id)
            if len(types) >= MAX_TYPES:
                return jsonify(error="Maximum number of Pomo types reached.", code="limit"), 400
            item = _clean_type(body, cats_by_id=cats_by_id)
            if item is None:
                return jsonify(error="Enter a valid topic name for this Pomo type.", code="bad_request"), 400
            if any(t["id"] == item["id"] for t in types):
                item["id"] = f"pomo-{uuid.uuid4().hex[:12]}"
            types.append(item)
            _atomic_write(_types_path(), types)
        return jsonify(type=item, types=types), 201

    @app.put("/api/pomodoro/types/<type_id>")
    def pomodoro_update_type(type_id):
        if not ID_RE.fullmatch(type_id):
            return jsonify(error="Invalid Pomo type ID.", code="bad_request"), 400
        body = request.get_json(silent=True) or {}
        with _write_lock:
            cats_by_id = {c["id"]: c for c in _load_categories()}
            types = _load_types(cats_by_id)
            idx = next((i for i, t in enumerate(types) if t["id"] == type_id), None)
            if idx is None:
                return jsonify(error="Pomo type not found.", code="not_found"), 404
            updated = _clean_type(body, existing_id=type_id, cats_by_id=cats_by_id)
            if updated is None:
                return jsonify(error="Enter a valid topic name for this Pomo type.", code="bad_request"), 400
            types[idx] = updated
            _atomic_write(_types_path(), types)
        return jsonify(type=updated, types=types)

    @app.delete("/api/pomodoro/types/<type_id>")
    def pomodoro_delete_type(type_id):
        if not ID_RE.fullmatch(type_id):
            return jsonify(error="Invalid Pomo type ID.", code="bad_request"), 400
        with _write_lock:
            cats_by_id = {c["id"]: c for c in _load_categories()}
            types = _load_types(cats_by_id)
            if len(types) <= 1:
                return jsonify(error="Keep at least one Pomo type.", code="last_type"), 400
            remaining = [t for t in types if t["id"] != type_id]
            if len(remaining) == len(types):
                return jsonify(error="Pomo type not found.", code="not_found"), 404
            _atomic_write(_types_path(), remaining)
        return jsonify(ok=True, types=remaining)

    # ------------------------------------------------------------ Sessions
    @app.post("/api/pomodoro/sessions")
    def pomodoro_add_session():
        body = request.get_json(silent=True) or {}
        with _write_lock:
            cats_by_id = {c["id"]: c for c in _load_categories()}
            types = _load_types(cats_by_id)
            types_by_id = {t["id"]: t for t in types}
            sessions = _load_sessions(cats_by_id)
            if len(sessions) >= MAX_SESSIONS:
                return jsonify(error="Session history limit reached.", code="limit"), 400
            item = _clean_session(body, types_by_id=types_by_id, cats_by_id=cats_by_id)
            if item is None:
                return jsonify(error="Invalid Pomodoro session.", code="bad_request"), 400
            sessions.insert(0, item)
            sessions.sort(key=lambda s: s["endedAt"], reverse=True)
            _atomic_write(_sessions_path(), sessions)
        return jsonify(session=item, count=len(sessions)), 201

    @app.patch("/api/pomodoro/sessions/<session_id>")
    def pomodoro_patch_session(session_id):
        if not ID_RE.fullmatch(session_id):
            return jsonify(error="Invalid session ID.", code="bad_request"), 400
        body = request.get_json(silent=True) or {}
        with _write_lock:
            cats_by_id = {c["id"]: c for c in _load_categories()}
            types = _load_types(cats_by_id)
            types_by_id = {t["id"]: t for t in types}
            sessions = _load_sessions(cats_by_id)
            idx = next((i for i, s in enumerate(sessions) if s["id"] == session_id), None)
            if idx is None:
                return jsonify(error="Session not found.", code="not_found"), 404
            cur = dict(sessions[idx])
            if "note" in body:
                cur["note"] = str(body.get("note") or "").strip()[:MAX_NOTE]
            if "typeId" in body:
                new_tid = str(body.get("typeId") or "").strip()
                if new_tid in types_by_id:
                    t = types_by_id[new_tid]
                    cur["typeId"] = t["id"]
                    cur["typeName"] = t["name"]
                    cur["typeCategory"] = t["category"]
                    cur["typeCategoryLabel"] = cats_by_id[t["category"]]["label"] if t["category"] in cats_by_id else ""
                    cur["typeEmoji"] = t["emoji"]
                    cur["typeColor"] = t["color"]
            cleaned = _clean_session(cur, types_by_id=types_by_id, cats_by_id=cats_by_id, existing_id=session_id)
            sessions[idx] = cleaned
            _atomic_write(_sessions_path(), sessions)
        return jsonify(session=cleaned)

    @app.delete("/api/pomodoro/sessions/<session_id>")
    def pomodoro_delete_session(session_id):
        if not ID_RE.fullmatch(session_id):
            return jsonify(error="Invalid session ID.", code="bad_request"), 400
        with _write_lock:
            cats_by_id = {c["id"]: c for c in _load_categories()}
            sessions = _load_sessions(cats_by_id)
            remaining = [s for s in sessions if s["id"] != session_id]
            if len(remaining) == len(sessions):
                return jsonify(error="Session not found.", code="not_found"), 404
            _atomic_write(_sessions_path(), remaining)
        return jsonify(ok=True, count=len(remaining))

    # ------------------------------------------------------------ Preferences & Export
    @app.put("/api/pomodoro/prefs")
    def pomodoro_save_prefs():
        body = request.get_json(silent=True) or {}
        with _write_lock:
            prefs = _load_prefs()
            if isinstance(body.get("chime"), bool):
                prefs["chime"] = body["chime"]
            if isinstance(body.get("autoBreak"), bool):
                prefs["autoBreak"] = body["autoBreak"]
            if "dailyGoal" in body:
                prefs["dailyGoal"] = _int_clamp(body.get("dailyGoal"), 1, 40, prefs["dailyGoal"])
            if isinstance(body.get("lastTypeId"), str) and ID_RE.fullmatch(body["lastTypeId"]):
                prefs["lastTypeId"] = body["lastTypeId"]
            if isinstance(body.get("docTypes"), dict):
                doc_types = dict(prefs.get("docTypes") or {})
                for k, v in body["docTypes"].items():
                    if isinstance(k, str) and HASH_RE.fullmatch(k) and isinstance(v, str) and ID_RE.fullmatch(v):
                        doc_types[k] = v
                if len(doc_types) > 500:
                    keys = list(doc_types.keys())[-500:]
                    doc_types = {k: doc_types[k] for k in keys}
                prefs["docTypes"] = doc_types
            _atomic_write(_prefs_path(), prefs)
        return jsonify(prefs=prefs)

    @app.get("/api/pomodoro/export.csv")
    def pomodoro_export_csv():
        with _write_lock:
            cats_by_id = {c["id"]: c for c in _load_categories()}
            sessions = _load_sessions(cats_by_id)
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow([
            "Date", "Started", "Ended", "Pomo Type", "Category", "Emoji",
            "Duration (min)", "Planned (min)", "Status", "Document", "Start Page", "End Page", "Note",
        ])
        for s in sessions:
            started_iso = datetime.fromtimestamp(s["startedAt"] / 1000).strftime("%Y-%m-%d %H:%M")
            ended_iso = datetime.fromtimestamp(s["endedAt"] / 1000).strftime("%Y-%m-%d %H:%M")
            cat_label = (
                cats_by_id[s["typeCategory"]]["label"]
                if s["typeCategory"] in cats_by_id
                else (s.get("typeCategoryLabel") or s["typeCategory"] or "Uncategorized")
            )
            writer.writerow([
                s["date"],
                started_iso,
                ended_iso,
                s["typeName"],
                cat_label,
                s["typeEmoji"],
                round(s["durationSec"] / 60, 1),
                round(s["plannedSec"] / 60, 1),
                s["status"],
                s["docName"],
                s["startPage"] or "",
                s["endPage"] or "",
                s["note"],
            ])
        csv_text = "\ufeff" + buf.getvalue()
        return Response(
            csv_text,
            mimetype="text/csv; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="om-reader-pomodoro-history.csv"'},
        )
