"""Research hub plugin (server side).

Mounts the SQLite-backed research API and the React workspace at /hub.
Browser half: static/hub (built from Code/web with `npm run build`).
"""
from __future__ import annotations

from flask import Response, jsonify, request, send_from_directory
from storage import CODE_DIR

from . import service, stations

BASE = CODE_DIR
HUB_DIST = BASE / "static" / "hub"


def _error(exc: Exception):
    status = 404 if isinstance(exc, LookupError) else 400
    return jsonify(error=str(exc)), status


def register(app, svc):
    @app.get("/api/research/hubs")
    def hubs():
        return jsonify(hubs=service.list_hubs())

    @app.post("/api/research/hubs")
    def hubs_create():
        payload = request.get_json(silent=True) or {}
        try:
            return jsonify(hub=service.create_hub(payload.get("name"), payload.get("note") or "")), 201
        except (ValueError, LookupError) as exc:
            return _error(exc)

    @app.delete("/api/research/hubs/<hub_id>")
    def hubs_delete(hub_id):
        service.delete_hub(hub_id)
        return jsonify(ok=True)

    @app.get("/api/research/hubs/<hub_id>")
    def hub_detail(hub_id):
        hub = service.get_hub(hub_id)
        return (jsonify(hub=hub) if hub else (jsonify(error="That hub no longer exists."), 404))

    @app.post("/api/research/hubs/<hub_id>/resources")
    def resource_add(hub_id):
        payload = request.get_json(silent=True) or {}
        try:
            return jsonify(resource=service.add_resource(hub_id, payload)), 201
        except (ValueError, LookupError) as exc:
            return _error(exc)

    @app.patch("/api/research/resources/<resource_id>")
    def resource_update(resource_id):
        payload = request.get_json(silent=True) or {}
        try:
            return jsonify(resource=service.update_resource(resource_id, payload))
        except (ValueError, LookupError) as exc:
            return _error(exc)

    @app.delete("/api/research/resources/<resource_id>")
    def resource_delete(resource_id):
        service.delete_resource(resource_id)
        return jsonify(ok=True)

    @app.put("/api/research/hubs/<hub_id>/template")
    def template_save(hub_id):
        payload = request.get_json(silent=True) or {}
        try:
            return jsonify(template=service.save_template(hub_id, payload))
        except (ValueError, LookupError) as exc:
            return _error(exc)

    @app.post("/api/research/hubs/<hub_id>/run")
    def hub_run(hub_id):
        payload = request.get_json(silent=True) or {}
        try:
            return jsonify(job=service.start_job(hub_id, str(payload.get("model") or ""))), 202
        except (ValueError, LookupError) as exc:
            return _error(exc)

    @app.get("/api/research/jobs/<job_id>")
    def job_get(job_id):
        job = service.job_status(job_id)
        return (jsonify(job=job) if job else (jsonify(error="That run no longer exists."), 404))

    @app.post("/api/research/jobs/<job_id>/cancel")
    def job_cancel(job_id):
        service.cancel_job(job_id)
        return jsonify(ok=True)

    @app.get("/api/research/hubs/<hub_id>/matrix")
    def hub_matrix(hub_id):
        try:
            return jsonify(matrix=service.matrix(hub_id, request.args.get("job") or None))
        except LookupError as exc:
            return _error(exc)

    @app.get("/api/research/hubs/<hub_id>/export.csv")
    def hub_export(hub_id):
        try:
            data = service.export_csv(hub_id, request.args.get("job") or None)
        except LookupError as exc:
            return _error(exc)
        return Response(data, mimetype="text/csv",
                        headers={"Content-Disposition": "attachment; filename=synthesis-matrix.csv"})

    @app.put("/api/research/cells/<cell_id>")
    def cell_edit(cell_id):
        payload = request.get_json(silent=True) or {}
        try:
            return jsonify(cell=service.update_cell(cell_id, payload))
        except (ValueError, LookupError) as exc:
            return _error(exc)

    @app.get("/api/research/hubs/<hub_id>/canvas")
    def canvas_get(hub_id):
        return jsonify(canvas=service.get_canvas(hub_id))

    @app.put("/api/research/hubs/<hub_id>/canvas")
    def canvas_put(hub_id):
        payload = request.get_json(silent=True) or {}
        try:
            return jsonify(canvas=service.save_canvas(hub_id, payload))
        except (ValueError, LookupError) as exc:
            return _error(exc)

    @app.post("/api/research/query")
    def query_run():
        payload = request.get_json(silent=True) or {}
        try:
            return jsonify(result=service.run_query(payload.get("sql")))
        except ValueError as exc:
            return _error(exc)

    @app.get("/api/research/schema")
    def query_schema():
        return jsonify(tables=service.schema_text())

    @app.post("/api/research/sample")
    def sample_hub():
        return jsonify(service.ensure_sample())

    # ------------------------------------------------------------ stations + PDFs
    @app.get("/api/research/stations")
    def stations_list():
        return jsonify(stations=stations.list_stations())

    @app.post("/api/research/stations")
    def stations_add():
        payload = request.get_json(silent=True) or {}
        try:
            return jsonify(station=stations.add_station(payload.get("name"), payload.get("path"))), 201
        except ValueError as exc:
            return _error(exc)

    @app.delete("/api/research/stations/<station_id>")
    def stations_delete(station_id):
        try:
            stations.delete_station(station_id)
        except LookupError as exc:
            return _error(exc)
        return jsonify(ok=True)

    @app.get("/api/research/stations/<station_id>/files")
    def stations_files(station_id):
        try:
            return jsonify(stations.station_files(station_id))
        except LookupError as exc:
            return _error(exc)

    @app.get("/api/research/pdfs")
    def stations_pdfs():
        return jsonify(pdfs=stations.all_pdfs())

    @app.get("/api/research/memos")
    def hub_memos():
        from plugins.notebook import all_clips
        memos = all_clips()
        for memo in memos:
            memo["doc_path"] = stations.resolve_pdf(memo.get("file") or "")
        service.sync_memos(memos)
        return jsonify(memos=memos)

    @app.get("/hub")
    @app.get("/hub/<path:rest>")
    def hub_page(rest: str = ""):
        index = HUB_DIST / "index.html"
        if not index.exists():
            return Response(
                "<!doctype html><meta charset='utf-8'><title>Research hub</title>"
                "<body style=\"font:15px/1.6 system-ui;padding:40px;max-width:640px\">"
                "<h1>Research hub is not built</h1>"
                "<p>Run <code>cd Code/web &amp;&amp; npm install &amp;&amp; npm run build</code>, then reload.</p>",
                mimetype="text/html", status=503)
        if rest and (HUB_DIST / rest).is_file():
            return send_from_directory(HUB_DIST, rest)
        return send_from_directory(HUB_DIST, "index.html")
