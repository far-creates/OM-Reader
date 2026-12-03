"""Research hub service: hubs, templates, extraction jobs, matrix, canvas and SQL access.

The extraction runner is a background thread over the existing Gemini key ring in
`plugins/gemini.py` (same accounts, models and error explanations as document chat).
A job is a row in `jobs`; its state is on disk, so a stopped app can resume by running
the matrix again — unchanged cells come straight from `cache` at no cost.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import threading
import time
import uuid
from datetime import datetime, timezone

from plugins import gemini

from . import db
from . import seed

FIELD_TYPES = {"text", "long", "number", "enum"}
MAX_RESOURCES = 500
MAX_TEXT = 400_000
MAX_FIELDS = 24
MAX_QUERY_ROWS = 500
WRITE_WORDS = re.compile(r"\b(insert|update|delete|drop|alter|create|attach|detach|replace|vacuum|pragma|reindex)\b", re.I)

_running: dict[str, threading.Event] = {}
_running_lock = threading.Lock()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _id() -> str:
    return uuid.uuid4().hex


def _row(row) -> dict:
    return dict(row) if row is not None else None


# ------------------------------------------------------------------ hubs
def list_hubs() -> list[dict]:
    with db.session() as conn:
        rows = conn.execute(
            """SELECT h.*,
                      (SELECT COUNT(*) FROM resources r WHERE r.hub_id = h.id) AS resource_count,
                      (SELECT COUNT(*) FROM jobs j WHERE j.hub_id = h.id) AS job_count
               FROM hubs h ORDER BY h.updated_at DESC"""
        ).fetchall()
    return [dict(r) for r in rows]


def create_hub(name: str, note: str = "") -> dict:
    name = " ".join(str(name or "").split())[:120] or "Untitled hub"
    hub_id, now = _id(), _now()
    with db.session() as conn:
        conn.execute(
            "INSERT INTO hubs (id, name, note, created_at, updated_at) VALUES (?,?,?,?,?)",
            (hub_id, name, str(note or "")[:400], now, now),
        )
        template_id = _id()
        conn.execute(
            "INSERT INTO templates (id, hub_id, name, version, instruction, updated_at) VALUES (?,?,?,?,?,?)",
            (template_id, hub_id, "Methods matrix", 1,
             "Extract only what the document states. If a value is absent, return null and confidence 0.", now),
        )
        defaults = [
            ("method", "Method", "text", "The core technique or approach."),
            ("sample", "Sample", "text", "Who or what was studied, with size."),
            ("design", "Design", "enum", "How the study was designed."),
            ("finding", "Key finding", "long", "The main reported result, in one sentence."),
        ]
        for pos, (key, label, kind, prompt) in enumerate(defaults):
            conn.execute(
                "INSERT INTO fields (id, template_id, key, label, type, options, prompt, position)"
                " VALUES (?,?,?,?,?,?,?,?)",
                (_id(), template_id, key, label, kind, "[]", prompt, pos),
            )
    return get_hub(hub_id)


def delete_hub(hub_id: str) -> None:
    with db.session() as conn:
        conn.execute("DELETE FROM hubs WHERE id = ?", (hub_id,))


def _template(conn, hub_id: str) -> dict | None:
    row = conn.execute("SELECT * FROM templates WHERE hub_id = ? ORDER BY updated_at DESC LIMIT 1", (hub_id,)).fetchone()
    if row is None:
        return None
    tpl = dict(row)
    tpl["fields"] = [dict(f) for f in conn.execute(
        "SELECT * FROM fields WHERE template_id = ? ORDER BY position, rowid", (tpl["id"],)).fetchall()]
    for field in tpl["fields"]:
        try:
            field["options"] = json.loads(field["options"] or "[]")
        except json.JSONDecodeError:
            field["options"] = []
    return tpl


def get_hub(hub_id: str) -> dict | None:
    with db.session() as conn:
        hub = conn.execute("SELECT * FROM hubs WHERE id = ?", (hub_id,)).fetchone()
        if hub is None:
            return None
        data = dict(hub)
        data["template"] = _template(conn, hub_id)
        data["resources"] = [dict(r) for r in conn.execute(
            "SELECT id, title, authors, year, venue, doc_hash, doc_path, page_count, state, error, added_at,"
            " LENGTH(source_text) AS text_length FROM resources WHERE hub_id = ? ORDER BY added_at",
            (hub_id,)).fetchall()]
        job = conn.execute("SELECT * FROM jobs WHERE hub_id = ? ORDER BY created_at DESC LIMIT 1", (hub_id,)).fetchone()
        data["job"] = _row(job)
    return data


def touch_hub(conn, hub_id: str) -> None:
    conn.execute("UPDATE hubs SET updated_at = ? WHERE id = ?", (_now(), hub_id))


# ------------------------------------------------------------------ resources
def add_resource(hub_id: str, payload: dict) -> dict:
    title = " ".join(str(payload.get("title") or "").split())[:300]
    if not title:
        raise ValueError("A resource needs a title.")
    text = str(payload.get("text") or "")[:MAX_TEXT]
    year = payload.get("year")
    try:
        year = int(year) if year not in (None, "") else None
    except (TypeError, ValueError):
        year = None
    with db.session() as conn:
        count = conn.execute("SELECT COUNT(*) FROM resources WHERE hub_id = ?", (hub_id,)).fetchone()[0]
        if count >= MAX_RESOURCES:
            raise ValueError(f"A hub holds up to {MAX_RESOURCES} resources.")
        rid = _id()
        conn.execute(
            """INSERT INTO resources (id, hub_id, title, authors, year, venue, doc_hash, doc_path, source_text,
                                      page_count, state, added_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,'queued',?)""",
            (rid, hub_id, title, str(payload.get("authors") or "")[:200], year,
             str(payload.get("venue") or "")[:120], str(payload.get("doc_hash") or "")[:40],
             str(payload.get("doc_path") or "")[:1000],
             text, len(re.findall(r"\[page \d+\]", text)), _now()),
        )
        touch_hub(conn, hub_id)
        return dict(conn.execute("SELECT * FROM resources WHERE id = ?", (rid,)).fetchone())


def update_resource(resource_id: str, payload: dict) -> dict:
    with db.session() as conn:
        row = conn.execute("SELECT * FROM resources WHERE id = ?", (resource_id,)).fetchone()
        if row is None:
            raise LookupError("That resource no longer exists.")
        fields, values = [], []
        for key, cast in (("title", str), ("authors", str), ("venue", str), ("source_text", str),
                          ("doc_path", str)):
            if key in payload:
                fields.append(f"{key} = ?")
                values.append(cast(payload.get(key) or "")[:MAX_TEXT])
        if "year" in payload:
            fields.append("year = ?")
            try:
                values.append(int(payload["year"]) if payload.get("year") not in (None, "") else None)
            except (TypeError, ValueError):
                values.append(None)
        if fields:
            values.append(resource_id)
            conn.execute(f"UPDATE resources SET {', '.join(fields)} WHERE id = ?", values)
        return dict(conn.execute("SELECT * FROM resources WHERE id = ?", (resource_id,)).fetchone())


def delete_resource(resource_id: str) -> None:
    with db.session() as conn:
        conn.execute("DELETE FROM resources WHERE id = ?", (resource_id,))


# ------------------------------------------------------------------ template
def save_template(hub_id: str, payload: dict) -> dict:
    fields = payload.get("fields")
    if not isinstance(fields, list) or not fields:
        raise ValueError("A template needs at least one column.")
    if len(fields) > MAX_FIELDS:
        raise ValueError(f"A template holds up to {MAX_FIELDS} columns.")
    cleaned, seen = [], set()
    for pos, raw in enumerate(fields):
        if not isinstance(raw, dict):
            raise ValueError("Each column must be an object.")
        label = " ".join(str(raw.get("label") or "").split())[:80]
        if not label:
            raise ValueError("Every column needs a label.")
        key = re.sub(r"[^a-z0-9_]", "", str(raw.get("key") or "").lower().replace(" ", "_"))
        key = key or f"field_{pos + 1}"
        while key in seen:
            key = f"{key}_2"
        seen.add(key)
        kind = str(raw.get("type") or "text")
        options = raw.get("options") or []
        if kind not in FIELD_TYPES:
            raise ValueError(f"Unknown column type: {kind}")
        cleaned.append({
            "key": key, "label": label, "type": kind,
            "prompt": str(raw.get("prompt") or "")[:400],
            "options": [str(o)[:40] for o in options][:12] if isinstance(options, list) else [],
        })
    with db.session() as conn:
        tpl = _template(conn, hub_id)
        if tpl is None:
            raise LookupError("This hub has no template.")
        version = tpl["version"] + 1
        conn.execute(
            "UPDATE templates SET name = ?, version = ?, instruction = ?, updated_at = ? WHERE id = ?",
            (" ".join(str(payload.get("name") or tpl["name"]).split())[:80] or tpl["name"], version,
             str(payload.get("instruction") or tpl["instruction"])[:800], _now(), tpl["id"]),
        )
        conn.execute("DELETE FROM fields WHERE template_id = ?", (tpl["id"],))
        for pos, f in enumerate(cleaned):
            conn.execute(
                "INSERT INTO fields (id, template_id, key, label, type, options, prompt, position) VALUES (?,?,?,?,?,?,?,?)",
                (_id(), tpl["id"], f["key"], f["label"], f["type"], json.dumps(f["options"]), f["prompt"], pos),
            )
        touch_hub(conn, hub_id)
        return _template(conn, hub_id)


# ------------------------------------------------------------------ matrix
def latest_job(conn, hub_id: str) -> dict | None:
    return _row(conn.execute(
        "SELECT * FROM jobs WHERE hub_id = ? ORDER BY created_at DESC LIMIT 1", (hub_id,)).fetchone())


def matrix(hub_id: str, job_id: str | None = None) -> dict:
    with db.session() as conn:
        hub = conn.execute("SELECT * FROM hubs WHERE id = ?", (hub_id,)).fetchone()
        if hub is None:
            raise LookupError("That hub no longer exists.")
        job = _row(conn.execute("SELECT * FROM jobs WHERE id = ? AND hub_id = ?", (job_id, hub_id)).fetchone()) \
            if job_id else latest_job(conn, hub_id)
        tpl = _template(conn, hub_id)
        fields = tpl["fields"] if tpl else []
        resources = [dict(r) for r in conn.execute(
            "SELECT id, title, authors, year, venue, doc_hash, doc_path, state, error FROM resources WHERE hub_id = ? ORDER BY added_at",
            (hub_id,)).fetchall()]
        cells: dict[str, dict] = {}
        if job:
            for row in conn.execute("SELECT * FROM cells WHERE job_id = ?", (job["id"],)).fetchall():
                cells[f"{row['resource_id']}:{row['field_key']}"] = dict(row)
        rows = []
        for resource in resources:
            row_cells = {}
            for field in fields:
                cell = cells.get(f"{resource['id']}:{field['key']}")
                if cell is None and job:
                    cell = {"state": "missing", "value": None, "confidence": None}
                row_cells[field["key"]] = cell
            rows.append({**resource, "cells": row_cells})
        flat = list(cells.values())
        stats = {
            "resources": len(resources),
            "columns": len(fields),
            "filled": sum(1 for c in flat if c["state"] in ("done", "human") and (c["value"] or c["value"] == 0)),
            "low_confidence": sum(1 for c in flat if c["state"] == "done" and (c["confidence"] or 0) < 0.6),
            "overrides": sum(1 for c in flat if c["state"] == "human"),
            "failed": sum(1 for c in flat if c["state"] == "failed"),
            "pending": sum(1 for c in flat if c["state"] == "pending"),
        }
        return {"hub": dict(hub), "template": tpl, "job": job, "resources": rows, "stats": stats}


def update_cell(cell_id: str, payload: dict) -> dict:
    with db.session() as conn:
        row = conn.execute("SELECT * FROM cells WHERE id = ?", (cell_id,)).fetchone()
        if row is None:
            raise LookupError("That cell no longer exists.")
        value = payload.get("value")
        if value is not None and not isinstance(value, str):
            value = json.dumps(value)
        if value is not None:
            value = value[:4000]
        quote = str(payload.get("quote", row["quote"]) or "")[:2000]
        conn.execute(
            "UPDATE cells SET value = ?, quote = ?, state = 'human', error = '', edited_at = ? WHERE id = ?",
            (value, quote, _now(), cell_id),
        )
        return dict(conn.execute("SELECT * FROM cells WHERE id = ?", (cell_id,)).fetchone())


# ------------------------------------------------------------------ jobs
def _cache_key(resource: dict, template_id: str, version: int, field_key: str, model: str) -> str:
    digest = hashlib.sha1(f"{template_id}|{version}|{field_key}|{model}".encode()).hexdigest()
    text_hash = hashlib.sha1((resource.get("source_text") or "").encode()).hexdigest()
    return f"{text_hash}:{digest}"


def _prompt(template: dict, fields: list[dict], resource: dict) -> str:
    spec = []
    for f in fields:
        shape = {"text": "string", "long": "one-sentence string", "number": "number",
                 "enum": "one of " + json.dumps(f["options"])}[f["type"]]
        spec.append(f'- "{f["key"]}" ({f["label"]}): {f["prompt"] or "no extra note"} -> value must be {shape}')
    return (
        "You extract structured data from one research document for a synthesis matrix.\n"
        "Return ONLY JSON of this exact shape:\n"
        '{"cells": {"<field_key>": {"value": ..., "quote": "...", "page": <int or null>, '
        '"confidence": <0.0-1.0>}}}\n'
        "Rules: use only what the document states; if a value is absent use null and confidence 0. "
        "The quote must be verbatim from the text, at most 240 characters. "
        "page is the [page N] marker the quote came from.\n\n"
        f"Colours to fill:\n{chr(10).join(spec)}\n\n"
        f"Extra instruction: {template.get('instruction') or '-'}\n\n"
        f"DOCUMENT: {resource.get('title')} ({resource.get('year') or 'n.d.'})\n\n"
        f"{resource.get('source_text')[:120_000]}"
    )


def _call_gemini(key: str, model: str, prompt: str) -> dict:
    payload = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {"temperature": 0.1, "responseMimeType": "application/json"},
    }
    with gemini._open("POST", f"/models/{model}:generateContent", key, payload) as resp:
        data = json.load(resp)
    text, problem = gemini._extract(data if isinstance(data, dict) else {})
    if problem:
        raise RuntimeError(problem)
    text = (text or "").strip()
    match = re.search(r"\{.*\}", text, re.S)
    if not match:
        raise RuntimeError("The model returned no JSON.")
    return json.loads(match.group(0))


def _coerce(field: dict, raw) -> tuple[str | None, float]:
    if not isinstance(raw, dict):
        return None, 0.0
    value, conf = raw.get("value"), raw.get("confidence")
    conf = float(conf) if isinstance(conf, (int, float)) and not isinstance(conf, bool) else 0.5
    conf = min(1.0, max(0.0, conf))
    if value is None:
        return None, 0.0
    if field["type"] == "number":
        try:
            return str(float(value)) if isinstance(value, str) and value.strip() else str(value), conf
        except (TypeError, ValueError):
            return str(value)[:200], conf * 0.5
    return str(value)[:4000], conf


def _set_job(conn, job_id: str, **fields) -> None:
    keys = ", ".join(f"{k} = ?" for k in fields)
    conn.execute(f"UPDATE jobs SET {keys} WHERE id = ?", (*fields.values(), job_id))


def start_job(hub_id: str, model: str = "") -> dict:
    with db.session() as conn:
        hub = conn.execute("SELECT * FROM hubs WHERE id = ?", (hub_id,)).fetchone()
        if hub is None:
            raise LookupError("That hub no longer exists.")
        template = _template(conn, hub_id)
        if template is None or not template["fields"]:
            raise ValueError("Add at least one template column before running.")
        resources = [dict(r) for r in conn.execute(
            "SELECT * FROM resources WHERE hub_id = ? ORDER BY added_at", (hub_id,)).fetchall()]
        if not resources:
            raise ValueError("Add a resource before running an extraction.")
        running = conn.execute(
            "SELECT id FROM jobs WHERE hub_id = ? AND state IN ('queued','running')", (hub_id,)).fetchone()
        if running:
            raise ValueError("A run is already in progress for this hub.")
        job_id, now = _id(), _now()
        conn.execute(
            "INSERT INTO jobs (id, hub_id, template_id, template_version, model, state, total, created_at)"
            " VALUES (?,?,?,?,?,'queued',?,?)",
            (job_id, hub_id, template["id"], template["version"], model or "", len(resources) * len(template["fields"]), now),
        )
        # Human overrides win: copy the newest human value per resource/field into the new job.
        previous = conn.execute(
            """SELECT c.* FROM cells c JOIN jobs j ON j.id = c.job_id
               WHERE j.hub_id = ? AND c.state = 'human'
               ORDER BY c.edited_at DESC""", (hub_id,)).fetchall()
        human: dict[tuple[str, str], dict] = {}
        for row in previous:
            human.setdefault((row["resource_id"], row["field_key"]), dict(row))
        for resource in resources:
            for field in template["fields"]:
                override = human.get((resource["id"], field["key"]))
                if override:
                    conn.execute(
                        """INSERT INTO cells (id, job_id, resource_id, field_key, value, quote, page, confidence,
                                              model, state, edited_at) VALUES (?,?,?,?,?,?,?,?,?,'human',?)""",
                        (_id(), job_id, resource["id"], field["key"], override["value"], override["quote"],
                         override["page"], override["confidence"], override["model"], override["edited_at"]),
                    )
                else:
                    conn.execute(
                        "INSERT INTO cells (id, job_id, resource_id, field_key, state) VALUES (?,?,?,?,'pending')",
                        (_id(), job_id, resource["id"], field["key"]),
                    )
        conn.execute("UPDATE jobs SET total = total - ? WHERE id = ?",
                     (sum(1 for _ in human), job_id))
        touch_hub(conn, hub_id)
    cancel = threading.Event()
    with _running_lock:
        _running[job_id] = cancel
    threading.Thread(target=_work, args=(job_id, cancel), name=f"extract-{job_id[:8]}", daemon=True).start()
    return job_status(job_id)


def job_status(job_id: str) -> dict | None:
    with db.session() as conn:
        job = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if job is None:
            return None
        data = dict(job)
        per_resource = [dict(r) for r in conn.execute(
            """SELECT c.resource_id, r.title,
                      SUM(CASE WHEN c.state IN ('done','human') THEN 1 ELSE 0 END) AS done,
                      SUM(CASE WHEN c.state = 'failed' THEN 1 ELSE 0 END) AS failed,
                      COUNT(*) AS total
               FROM cells c JOIN resources r ON r.id = c.resource_id
               WHERE c.job_id = ? GROUP BY c.resource_id ORDER BY r.added_at""", (job_id,)).fetchall()]
    data["per_resource"] = per_resource
    return data


def cancel_job(job_id: str) -> None:
    with _running_lock:
        event = _running.get(job_id)
    if event:
        event.set()


def _work(job_id: str, cancel: threading.Event) -> None:
    try:
        with db.session() as conn:
            job = dict(conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone())
            hub = dict(conn.execute("SELECT * FROM hubs WHERE id = ?", (job["hub_id"],)).fetchone())
            template = _template(conn, job["hub_id"])
            resources = [dict(r) for r in conn.execute(
                "SELECT * FROM resources WHERE hub_id = ? ORDER BY added_at", (job["hub_id"],)).fetchall()]
            human = {(c["resource_id"], c["field_key"]) for c in conn.execute(
                "SELECT resource_id, field_key FROM cells WHERE job_id = ? AND state = 'human'", (job_id,)).fetchall()}

        key, _source, _account = gemini._active_account()
        if not key:
            with db.session() as conn:
                conn.execute(
                    "UPDATE cells SET state = 'failed', error = ? WHERE job_id = ? AND state = 'pending'",
                    ("No Gemini API key. Add one in the reader's Settings › Gemini panel.", job_id))
                _set_job(conn, job_id, state="failed", finished_at=_now(), failed_cells=job["total"],
                         message="No Gemini API key is configured, so nothing was sent to Google.")
            return

        model = job["model"]
        if not model:
            data = gemini._load()
            account = (data.get("accounts") or {}).get(data.get("active_account") or "", {})
            model = (account or {}).get("model") or "gemini-2.5-flash"

        with db.session() as conn:
            _set_job(conn, job_id, state="running", started_at=_now(),
                     message=f"Reading {len(resources)} resources with {model}.")
            conn.execute("UPDATE resources SET state = 'queued', error = '' WHERE hub_id = ?", (hub["id"],))

        done = failed = 0
        for resource in resources:
            if cancel.is_set():
                break
            with db.session() as conn:
                conn.execute("UPDATE resources SET state = 'running' WHERE id = ?", (resource["id"],))
            pending = [f for f in template["fields"] if (resource["id"], f["key"]) not in human]
            if not pending:
                with db.session() as conn:
                    conn.execute("UPDATE resources SET state = 'done' WHERE id = ?", (resource["id"],))
                continue
            if not (resource.get("source_text") or "").strip():
                with db.session() as conn:
                    conn.execute(
                        "UPDATE cells SET state = 'failed', error = ? WHERE job_id = ? AND resource_id = ? AND state = 'pending'",
                        ("No source text for this resource. Paste pages or attach a PDF.", job_id, resource["id"]))
                    conn.execute("UPDATE resources SET state = 'failed', error = ? WHERE id = ?",
                                 ("No source text.", resource["id"]))
                failed += len(pending)
                continue

            try:
                result = _call_gemini(key, model, _prompt(template, pending, resource))
                payload = result.get("cells") if isinstance(result, dict) else {}
                payload = payload if isinstance(payload, dict) else {}
                with db.session() as conn:
                    for field in pending:
                        value, conf = _coerce(field, payload.get(field["key"]))
                        raw = payload.get(field["key"]) or {}
                        quote = str(raw.get("quote") or "")[:1000] if isinstance(raw, dict) else ""
                        page = raw.get("page") if isinstance(raw, dict) else None
                        page = int(page) if isinstance(page, (int, float)) and not isinstance(page, bool) else None
                        ckey = _cache_key(resource, template["id"], job["template_version"], field["key"], model)
                        conn.execute(
                            """UPDATE cells SET value = ?, quote = ?, page = ?, confidence = ?, model = ?,
                                                state = 'done', error = '', extracted_at = ?
                               WHERE job_id = ? AND resource_id = ? AND field_key = ? AND state = 'pending'""",
                            (value, quote, page, conf, model, _now(), job_id, resource["id"], field["key"]))
                        conn.execute(
                            "INSERT OR REPLACE INTO cache (key, value, quote, page, confidence, model, created_at)"
                            " VALUES (?,?,?,?,?,?,?)",
                            (ckey, value, quote, page, conf, model, _now()))
                    conn.execute("UPDATE resources SET state = 'done' WHERE id = ?", (resource["id"],))
                    done += len(pending)
                    _set_job(conn, job_id, finished_cells=done, failed_cells=failed)
            except Exception as exc:  # noqa: BLE001 - a failed resource must not stop the batch
                message = str(exc)[:400]
                with db.session() as conn:
                    conn.execute(
                        """UPDATE cells SET state = 'failed', error = ?, model = ?
                           WHERE job_id = ? AND resource_id = ? AND state = 'pending'""",
                        (message, model, job_id, resource["id"]))
                    conn.execute("UPDATE resources SET state = 'failed', error = ? WHERE id = ?",
                                 (message, resource["id"]))
                    failed += len(pending)
                    _set_job(conn, job_id, finished_cells=done, failed_cells=failed)
                if "429" in message or "quota" in message.lower():
                    time.sleep(2)
                    continue

        with db.session() as conn:
            if cancel.is_set():
                conn.execute("UPDATE cells SET state = 'pending', error = '' WHERE job_id = ? AND state = 'pending'", (job_id,))
                conn.execute("UPDATE resources SET state = 'queued' WHERE hub_id = ? AND state = 'running'", (hub["id"],))
                _set_job(conn, job_id, state="cancelled", finished_at=_now(), message="Stopped. Run again to resume.")
            else:
                state = "done" if failed == 0 else ("failed" if done == 0 else "done")
                message = ("Extraction finished." if failed == 0 else
                           f"Finished with {failed} failed cell(s). Re-run to retry only those.")
                _set_job(conn, job_id, state=state, finished_at=_now(), message=message,
                         finished_cells=done, failed_cells=failed)
    except Exception as exc:  # noqa: BLE001 - surface runner failures in the job row
        try:
            with db.session() as conn:
                _set_job(conn, job_id, state="failed", finished_at=_now(), message=str(exc)[:400])
        except Exception:
            pass
    finally:
        with _running_lock:
            _running.pop(job_id, None)


# ------------------------------------------------------------------ canvas
def get_canvas(hub_id: str) -> dict:
    with db.session() as conn:
        nodes = [dict(n) for n in conn.execute("SELECT * FROM nodes WHERE hub_id = ? ORDER BY created_at", (hub_id,))]
        edges = [dict(e) for e in conn.execute("SELECT * FROM edges WHERE hub_id = ?", (hub_id,))]
    return {"nodes": nodes, "edges": edges}


def save_canvas(hub_id: str, payload: dict) -> dict:
    nodes = payload.get("nodes")
    edges = payload.get("edges")
    if not isinstance(nodes, list) or not isinstance(edges, list):
        raise ValueError("Canvas needs nodes and edges lists.")
    if len(nodes) > 1500 or len(edges) > 3000:
        raise ValueError("This canvas is too large.")
    with db.session() as conn:
        if hub_id not in {r[0] for r in conn.execute("SELECT id FROM hubs").fetchall()}:
            raise LookupError("That hub no longer exists.")
        conn.execute("DELETE FROM edges WHERE hub_id = ?", (hub_id,))
        conn.execute("DELETE FROM nodes WHERE hub_id = ?", (hub_id,))
        ids = set()
        for n in nodes:
            if not isinstance(n, dict):
                continue
            nid = str(n.get("id") or _id())[:40]
            if nid in ids:
                continue
            ids.add(nid)
            conn.execute(
                """INSERT INTO nodes (id, hub_id, kind, ref_kind, ref_id, ref_path, ref_page, label, detail, tone, x, y, created_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (nid, hub_id, str(n.get("kind") or "note")[:20], str(n.get("ref_kind") or "")[:20],
                 str(n.get("ref_id") or "")[:80], str(n.get("ref_path") or "")[:1000],
                 int(n["ref_page"]) if str(n.get("ref_page") or "").isdigit() else None,
                 str(n.get("label") or "")[:200],
                 str(n.get("detail") or "")[:1200], str(n.get("tone") or "slate")[:20],
                 float(n.get("x") or 0), float(n.get("y") or 0), _now()),
            )
        for e in edges:
            if not isinstance(e, dict):
                continue
            src, dst = str(e.get("source") or ""), str(e.get("target") or "")
            if src in ids and dst in ids and src != dst:
                conn.execute("INSERT INTO edges (id, hub_id, source, target, label) VALUES (?,?,?,?,?)",
                             (str(e.get("id") or _id())[:40], hub_id, src, dst, str(e.get("label") or "")[:80]))
        touch_hub(conn, hub_id)
    return get_canvas(hub_id)


# ------------------------------------------------------------------ memos
def sync_memos(memos: list[dict]) -> None:
    """Mirror notebook clips into SQLite so the organizer can filter them in SQL."""
    with db.session() as conn:
        conn.execute("DELETE FROM memos")
        for memo in memos:
            page = memo.get("page")
            conn.execute(
                """INSERT OR REPLACE INTO memos (id, notebook_id, notebook_name, title, body, emoji, file, doc_path, page, created)
                   VALUES (?,?,?,?,?,?,?,?,?,?)""",
                (str(memo.get("id") or "")[:64], str(memo.get("notebookId") or "")[:64],
                 str(memo.get("notebookName") or "")[:200], str(memo.get("title") or "")[:300],
                 str(memo.get("text") or "")[:20000], str(memo.get("emoji") or "")[:12],
                 str(memo.get("file") or "")[:300], str(memo.get("doc_path") or "")[:1000],
                 int(page) if isinstance(page, int) and not isinstance(page, bool) else None,
                 float(memo.get("created") or 0)),
            )


# ------------------------------------------------------------------ export + SQL
def export_csv(hub_id: str, job_id: str | None = None) -> str:
    data = matrix(hub_id, job_id)
    fields = data["template"]["fields"] if data["template"] else []
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(["resource", "authors", "year", *[f["label"] for f in fields], "citations"])
    for resource in data["resources"]:
        quotes = [f"[p.{c['page']}] {c['quote']}" for c in resource["cells"].values() if c and c.get("quote")]
        writer.writerow([resource["title"], resource["authors"], resource["year"] or "",
                         *[(resource["cells"].get(f["key"]) or {}).get("value") or "" for f in fields],
                         " | ".join(quotes)])
    return out.getvalue()


def schema_text() -> list[dict]:
    with db.session() as conn:
        tables = [r[0] for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").fetchall()]
        out = []
        for table in tables:
            columns = [dict(c) for c in conn.execute(f"PRAGMA table_info({table})").fetchall()]
            out.append({"table": table, "columns": [{"name": c["name"], "type": c["type"]} for c in columns]})
    return out


def run_query(sql: str) -> dict:
    text = str(sql or "").strip().rstrip(";").strip()
    if not text:
        raise ValueError("Write a query first.")
    if ";" in text:
        raise ValueError("Run one statement at a time.")
    if not re.match(r"^(select|with)\b", text, re.I):
        raise ValueError("The console is read-only: queries must start with SELECT or WITH.")
    if WRITE_WORDS.search(re.sub(r"'[^']*'", "", text)):
        raise ValueError("The console is read-only: writing statements are not allowed.")
    conn = db.read_session()
    deadline = time.monotonic() + 5
    conn.set_progress_handler(lambda: 1 if time.monotonic() > deadline else 0, 10_000)
    try:
        cursor = conn.execute(text)
        columns = [c[0] for c in cursor.description or []]
        rows = [list(r) for r in cursor.fetchmany(MAX_QUERY_ROWS)]
        return {"columns": columns, "rows": rows, "truncated": len(rows) == MAX_QUERY_ROWS, "ms": 0}
    except Exception as exc:  # noqa: BLE001 - the message is the product here
        raise ValueError(str(exc)[:300]) from None
    finally:
        conn.close()


# ------------------------------------------------------------------ sample
def ensure_sample() -> dict:
    with db.session() as conn:
        existing = conn.execute("SELECT id FROM hubs WHERE is_sample = 1 LIMIT 1").fetchone()
    if existing:
        return {"created": False, "hub": get_hub(existing[0])}
    hub = seed.build()
    return {"created": True, "hub": hub}
