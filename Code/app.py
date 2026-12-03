"""Local (offline) PDF reader.

Usage:
    python app.py                 # open the app and pick a file from inside the browser
    python app.py book.pdf        # open a file directly
"""
from __future__ import annotations

import argparse
import json
import os
import socket
import subprocess
import sys
import threading
import webbrowser
from pathlib import Path

from flask import Flask, Response, jsonify, request
from pdf_service import InvalidPDF, PDFError, PDFService
from plugins import load_plugins
from storage import APP_ROOT, CODE_DIR, DEFAULT_DATA_DIR, get_data_dir, migrate_legacy_data, set_data_dir

BASE = CODE_DIR
migrate_legacy_data()


def create_app(initial_file: str | None = None) -> Flask:
    app = Flask(__name__, static_folder=str(BASE / "static"), static_url_path="/static")
    app.config["MAX_CONTENT_LENGTH"] = 1024 ** 3        # 1 GB
    app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0          # don't cache during development
    app.json.ensure_ascii = False

    svc = PDFService()
    app.extensions["pdf_service"] = svc
    initial_id = svc.open_path(initial_file) if initial_file else None
    library_root: Path | None = None
    def favorites_file():
        return get_data_dir() / "favorite_folders.json"

    def read_favorites():
        try:
            data = json.loads(favorites_file().read_text(encoding="utf-8"))
            return data if isinstance(data, list) else []
        except (OSError, json.JSONDecodeError):
            return []

    def write_favorites(items):
        favorites_file().parent.mkdir(parents=True, exist_ok=True)
        temp = favorites_file().with_suffix(".tmp")
        temp.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
        temp.replace(favorites_file())

    def scan_library(folder: Path):
        files = []
        for file_path in sorted(folder.rglob("*"), key=lambda p: str(p).lower()):
            if file_path.is_file() and file_path.suffix.lower() == ".pdf":
                try:
                    rel = file_path.relative_to(folder).as_posix()
                    files.append({"path": rel, "name": file_path.name,
                                  "folder": str(Path(rel).parent) if "/" in rel else "",
                                  "size": file_path.stat().st_size})
                except (OSError, ValueError):
                    continue
        return files

    # ------------------------------------------------------------ Main page
    @app.get("/")
    @app.get("/reader")
    def index():
        return app.send_static_file("index.html")

    # ------------------------------------------------------------ Data storage
    @app.get("/api/storage")
    def storage_info():
        current = get_data_dir()
        return jsonify(data_dir=str(current), default_dir=str(DEFAULT_DATA_DIR), is_default=current == DEFAULT_DATA_DIR.resolve())

    @app.post("/api/storage/pick")
    def storage_pick():
        try:
            import tkinter as tk
            from tkinter import filedialog
            root = tk.Tk(); root.withdraw()
            try: root.attributes("-topmost", True)
            except Exception: pass
            selected = filedialog.askdirectory(title="Choose PDF Reader data folder")
            root.destroy()
        except Exception as exc:
            return jsonify(error=f"Could not open folder picker: {exc}"), 500
        return jsonify(cancelled=True) if not selected else jsonify(path=str(Path(selected).resolve()))

    @app.post("/api/storage/move")
    def storage_move():
        payload = request.get_json(silent=True) or {}
        raw = str(payload.get("path", "")).strip()
        if not raw: return jsonify(error="Choose a destination folder."), 400
        target = Path(raw).expanduser().resolve()
        current = get_data_dir()
        if target == current or target in current.parents or current in target.parents:
            return jsonify(error="Choose a separate folder outside the current data folder."), 400
        if target == BASE or BASE in target.parents or target == APP_ROOT or APP_ROOT in target.parents:
            return jsonify(error="The data folder must be outside the application Code folder."), 400
        try:
            target.mkdir(parents=True, exist_ok=True)
            if any(target.iterdir()):
                return jsonify(error="Choose an empty destination folder. Existing files will not be overwritten."), 409
            import shutil
            shutil.copytree(current, target, dirs_exist_ok=True)
            # Verify file count and sizes before switching configuration.
            src_files = sorted((p.relative_to(current).as_posix(), p.stat().st_size) for p in current.rglob("*") if p.is_file())
            dst_files = sorted((p.relative_to(target).as_posix(), p.stat().st_size) for p in target.rglob("*") if p.is_file())
            if src_files != dst_files:
                return jsonify(error="Verification failed. The original data is unchanged; destination was not activated."), 500
            set_data_dir(target)
            return jsonify(ok=True, data_dir=str(target), restart_required=True)
        except OSError as exc:
            return jsonify(error=f"Could not move data: {exc}"), 500

    @app.post("/api/storage/reset")
    def storage_reset():
        current = get_data_dir()
        target = DEFAULT_DATA_DIR.resolve()
        if current == target:
            return jsonify(ok=True, data_dir=str(target), restart_required=False)
        backup_old = None
        try:
            import shutil
            from datetime import datetime
            if target.exists() and any(target.iterdir()):
                backup_old = target.with_name(target.name + "-previous-" + datetime.now().strftime("%Y%m%d-%H%M%S"))
                target.rename(backup_old)  # preserve the old portable copy; never overwrite it
            target.mkdir(parents=True, exist_ok=True)
            shutil.copytree(current, target, dirs_exist_ok=True)
            src_files = sorted((p.relative_to(current).as_posix(), p.stat().st_size) for p in current.rglob("*") if p.is_file())
            dst_files = sorted((p.relative_to(target).as_posix(), p.stat().st_size) for p in target.rglob("*") if p.is_file())
            if src_files != dst_files:
                raise OSError("Verification failed; the active custom data folder was not changed.")
            set_data_dir(target)
            return jsonify(ok=True, data_dir=str(target), previous_data_backup=str(backup_old) if backup_old else None, restart_required=True)
        except OSError as exc:
            if target.exists() and not any(target.iterdir()):
                target.rmdir()
            if backup_old and backup_old.exists() and not target.exists():
                backup_old.rename(target)
            return jsonify(error=f"Could not restore portable data location: {exc}"), 500

    @app.post("/api/storage/backup")
    def storage_backup():
        try:
            import tkinter as tk
            from tkinter import filedialog
            root = tk.Tk(); root.withdraw()
            try: root.attributes("-topmost", True)
            except Exception: pass
            selected = filedialog.askdirectory(title="Choose backup destination")
            root.destroy()
            if not selected: return jsonify(cancelled=True)
            import shutil
            from datetime import datetime
            dest = Path(selected).resolve() / ("PDFReader-Data-Backup-" + datetime.now().strftime("%Y%m%d-%H%M%S"))
            shutil.copytree(get_data_dir(), dest)
            return jsonify(ok=True, backup_dir=str(dest))
        except Exception as exc:
            return jsonify(error=f"Backup failed: {exc}"), 500

    # ------------------------------------------------------------ Document
    @app.get("/api/initial")
    def initial():
        return jsonify(doc=svc.info(initial_id) if initial_id else None)

    @app.post("/api/open")
    def open_doc():
        file = request.files.get("file")
        if file is None:
            raise InvalidPDF("No file was sent.")
        doc_id = svc.open_bytes(file.read(), file.filename or "document.pdf",
                                request.form.get("password", ""))
        return jsonify(svc.info(doc_id))

    @app.post("/api/reader/open-path")
    def open_reader_path():
        """Open a PDF that already sits on this computer (a station file or a memo source)."""
        payload = request.get_json(silent=True) or {}
        raw = str(payload.get("path") or "").strip()
        if not raw:
            raise InvalidPDF("No PDF path was given.")
        path = Path(raw).expanduser()
        if path.suffix.lower() != ".pdf" or not path.is_file():
            raise InvalidPDF("That PDF is not available on this computer.")
        doc_id = svc.open_path(path, str(payload.get("password") or ""))
        info = dict(svc.info(doc_id))
        info["source_path"] = str(path)
        return jsonify(info)

    # ------------------------------------------------------------ Folder library
    @app.post("/api/library/pick")
    def pick_library():
        """Open a native folder picker and index PDFs in that folder (including subfolders)."""
        nonlocal library_root
        try:
            import tkinter as tk
            from tkinter import filedialog
            root = tk.Tk()
            root.withdraw()
            try:
                root.attributes("-topmost", True)
            except Exception:
                pass
            selected = filedialog.askdirectory(title="Choose a folder containing PDF files")
            root.destroy()
        except Exception as exc:
            return jsonify(error=f"Could not open the folder picker: {exc}"), 500

        if not selected:
            return jsonify(cancelled=True)
        library_root = Path(selected).resolve()
        files = scan_library(library_root)
        return jsonify(folder=library_root.name, folder_path=str(library_root), files=files)

    @app.get("/api/library/favorites")
    def list_favorites():
        return jsonify(favorites=read_favorites())

    @app.post("/api/library/favorites")
    def add_favorite():
        payload = request.get_json(silent=True) or {}
        raw_path = str(payload.get("path", "")).strip()
        name = str(payload.get("name", "")).strip()
        if not raw_path:
            return jsonify(error="Folder path is required."), 400
        folder = Path(raw_path).expanduser().resolve()
        if not folder.is_dir():
            return jsonify(error="That folder does not exist."), 404
        if not name:
            name = folder.name or str(folder)
        items = read_favorites()
        key = os.path.normcase(str(folder))
        if not any(os.path.normcase(item.get("path", "")) == key for item in items):
            items.append({"name": name[:80], "path": str(folder)})
        else:
            for item in items:
                if os.path.normcase(item.get("path", "")) == key:
                    item["name"] = name[:80]
        write_favorites(items)
        return jsonify(favorites=items)

    @app.delete("/api/library/favorites")
    def remove_favorite():
        payload = request.get_json(silent=True) or {}
        target = os.path.normcase(str(payload.get("path", "")))
        items = [item for item in read_favorites()
                 if os.path.normcase(item.get("path", "")) != target]
        write_favorites(items)
        return jsonify(favorites=items)

    @app.post("/api/library/load")
    def load_library_folder():
        nonlocal library_root
        payload = request.get_json(silent=True) or {}
        folder = Path(str(payload.get("path", ""))).expanduser().resolve()
        if not folder.is_dir():
            return jsonify(error="That folder is unavailable."), 404
        library_root = folder
        return jsonify(folder=folder.name, folder_path=str(folder), files=scan_library(folder))

    @app.post("/api/library/open")
    def open_library_file():
        if library_root is None:
            return jsonify(error="Choose a library folder first."), 400
        payload = request.get_json(silent=True) or {}
        rel_path = payload.get("path", "")
        try:
            candidate = (library_root / rel_path).resolve()
            candidate.relative_to(library_root)
        except (ValueError, OSError):
            return jsonify(error="Invalid file path."), 400
        if not candidate.is_file() or candidate.suffix.lower() != ".pdf":
            return jsonify(error="PDF file not found."), 404
        doc_id = svc.open_bytes(candidate.read_bytes(), candidate.name, payload.get("password", ""))
        info = svc.info(doc_id)
        info["library_path"] = candidate.relative_to(library_root).as_posix()
        return jsonify(info)

    def open_in_file_manager(target: Path, select_file: bool = False) -> None:
        if sys.platform.startswith("win"):
            if select_file:
                subprocess.Popen(["explorer", "/select,", str(target)])
            else:
                os.startfile(str(target))
        elif sys.platform == "darwin":
            cmd = ["open", "-R", str(target)] if select_file else ["open", str(target)]
            subprocess.Popen(cmd)
        else:
            folder = target.parent if select_file else target
            subprocess.Popen(["xdg-open", str(folder)])

    @app.post("/api/library/reveal")
    def reveal_library_item():
        payload = request.get_json(silent=True) or {}
        kind = str(payload.get("kind", "")).strip()
        raw_path = str(payload.get("path", "")).strip()
        try:
            if kind == "file":
                if library_root is None:
                    return jsonify(error="Choose a library folder first."), 400
                target = (library_root / raw_path).resolve()
                target.relative_to(library_root)
                if not target.exists():
                    return jsonify(error="File not found."), 404
                open_in_file_manager(target, select_file=True)
            elif kind == "folder":
                target = Path(raw_path).expanduser().resolve()
                if not target.is_dir():
                    return jsonify(error="Folder not found."), 404
                open_in_file_manager(target, select_file=False)
            else:
                return jsonify(error="Invalid item type."), 400
            return jsonify(ok=True)
        except (ValueError, OSError) as exc:
            return jsonify(error=f"Could not open folder: {exc}"), 500

    @app.get("/api/doc/<doc_id>")
    def doc_info(doc_id):
        return jsonify(svc.info(doc_id))

    @app.delete("/api/doc/<doc_id>")
    def doc_close(doc_id):
        svc.close(doc_id)
        return jsonify(ok=True)

    # ------------------------------------------------------------ Pages
    @app.get("/api/doc/<doc_id>/page/<int:n>.png")
    def page_png(doc_id, n):
        scale = request.args.get("scale", 1.0, type=float)
        data = svc.render_png(doc_id, n, scale)
        return Response(data, mimetype="image/png",
                        headers={"Cache-Control": "private, max-age=3600"})

    @app.get("/api/doc/<doc_id>/page/<int:n>/text")
    def page_text(doc_id, n):
        return jsonify(text=svc.page_text(doc_id, n))

    @app.get("/api/doc/<doc_id>/page/<int:n>/lines")
    def page_lines(doc_id, n):
        return jsonify(lines=svc.page_lines(doc_id, n))

    @app.get("/api/doc/<doc_id>/page/<int:n>/search")
    def page_search(doc_id, n):
        return jsonify(rects=svc.page_hits(doc_id, n, request.args.get("q", "")))

    @app.get("/api/doc/<doc_id>/search")
    def doc_search(doc_id):
        return jsonify(results=svc.search(doc_id, request.args.get("q", "")))

    # ------------------------------------------------------------ Plugins
    @app.get("/api/plugins")
    def plugin_scripts():
        folder = BASE / "static" / "js" / "plugins"
        return jsonify(scripts=[f"/static/js/plugins/{p.name}" for p in sorted(folder.glob("*.js"))])

    @app.errorhandler(PDFError)
    def handle_pdf_error(err: PDFError):
        return jsonify(error=err.message, code=err.code), err.status

    load_plugins(app, svc)
    from research import register as register_research
    register_research(app, svc)
    return app


def main() -> None:
    parser = argparse.ArgumentParser(description="OM PDF Reader — local offline PDF reader")
    parser.add_argument("file", nargs="?", help="optional PDF file to open on start")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()

    url = f"http://{args.host}:{args.port}"
    # A taskbar shortcut can be clicked repeatedly: reuse the running reader.
    try:
        with socket.create_connection((args.host, args.port), timeout=0.5):
            if not args.no_browser:
                webbrowser.open(url)
            print(f"OM PDF Reader is already running at {url}")
            return
    except OSError:
        pass

    try:
        get_data_dir()  # validate configured drive before starting; never silently fall back
    except RuntimeError as exc:
        message = f"OM PDF Reader data location error:\n\n{exc}"
        print(message, file=sys.stderr)
        if os.name == "nt":
            try:
                import ctypes
                ctypes.windll.user32.MessageBoxW(0, message, "OM PDF Reader - Data location error", 0x10)
            except Exception:
                pass
        sys.exit(1)
    app = create_app(args.file)
    print(f"Reader running at {url}  (Ctrl+C to quit)")
    if not args.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    app.run(host=args.host, port=args.port, debug=False, threaded=True)


if __name__ == "__main__":
    main()
