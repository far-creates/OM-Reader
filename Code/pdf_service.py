"""PDF service layer.

All PyMuPDF logic lives here. app.py only calls this class, and
plugins (plugins/) can get access to an open document via `svc.use(doc_id)`.
"""
from __future__ import annotations

import hashlib
import threading
import uuid
from collections import OrderedDict
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

try:
    import pymupdf
except ImportError:  # older PyMuPDF versions
    import fitz as pymupdf


# ----------------------------------------------------------------- Errors
class PDFError(Exception):
    status = 400
    code = "pdf_error"
    message = "Could not process the file."

    def __init__(self, message: str | None = None):
        if message:
            self.message = message
        super().__init__(self.message)


class InvalidPDF(PDFError):
    message = "This file is not a valid PDF."


class PasswordRequired(PDFError):
    status, code, message = 401, "password_required", "This file is password-protected."


class WrongPassword(PDFError):
    status, code, message = 401, "wrong_password", "Wrong password."


class DocNotFound(PDFError):
    status, code, message = 404, "not_found", "This document is no longer open."


class PageNotFound(PDFError):
    status, code, message = 404, "page_not_found", "That page does not exist."


# ----------------------------------------------------------------- Service
@dataclass
class Entry:
    doc: "pymupdf.Document"
    filename: str
    digest: str


class PDFService:
    MAX_OPEN = 8        # maximum number of open documents; the oldest is closed
    CACHE_SIZE = 48     # number of page images kept in memory

    def __init__(self) -> None:
        # PyMuPDF is not thread-safe and the Flask server is multi-threaded, so everything runs under one lock.
        self.lock = threading.RLock()
        self._docs: OrderedDict[str, Entry] = OrderedDict()
        self._cache: OrderedDict[tuple, bytes] = OrderedDict()

    # ---- opening and closing
    def open_bytes(self, data: bytes, filename: str, password: str = "") -> str:
        try:
            doc = pymupdf.open(stream=data, filetype="pdf")
        except Exception as exc:
            raise InvalidPDF() from exc

        if doc.needs_pass:
            if not password:
                doc.close()
                raise PasswordRequired()
            if not doc.authenticate(password):
                doc.close()
                raise WrongPassword()

        doc_id = uuid.uuid4().hex[:12]
        with self.lock:
            self._docs[doc_id] = Entry(doc, filename, hashlib.sha1(data).hexdigest())
            while len(self._docs) > self.MAX_OPEN:
                self.close(next(iter(self._docs)))
        return doc_id

    def open_path(self, path: str | Path, password: str = "") -> str:
        p = Path(path)
        return self.open_bytes(p.read_bytes(), p.name, password)

    def close(self, doc_id: str) -> None:
        with self.lock:
            entry = self._docs.pop(doc_id, None)
            if entry:
                entry.doc.close()
            for key in [k for k in self._cache if k[0] == doc_id]:
                del self._cache[key]

    @contextmanager
    def use(self, doc_id: str):
        """Safe access to the document object: `with svc.use(id) as doc: ...`"""
        with self.lock:
            entry = self._docs.get(doc_id)
            if entry is None:
                raise DocNotFound()
            yield entry.doc

    def filename(self, doc_id: str) -> str:
        with self.use(doc_id):
            return self._docs[doc_id].filename

    @staticmethod
    def page(doc, n: int):
        if not 1 <= n <= doc.page_count:
            raise PageNotFound()
        return doc[n - 1]

    # ---- document info
    def info(self, doc_id: str) -> dict:
        with self.use(doc_id) as doc:
            entry = self._docs[doc_id]
            meta = doc.metadata or {}
            toc = [
                [lvl, title.strip(), page]
                for lvl, title, page in doc.get_toc(simple=True)
                if page >= 1
            ]
            return {
                "id": doc_id,
                "filename": entry.filename,
                "hash": entry.digest,
                "page_count": doc.page_count,
                # size of each page (unit: points) so space can be reserved before rendering
                "pages": [[round(p.rect.width, 2), round(p.rect.height, 2)] for p in doc],
                "toc": toc,
                "title": meta.get("title") or "",
                "author": meta.get("author") or "",
            }

    # ---- rendering
    def render_png(self, doc_id: str, n: int, scale: float) -> bytes:
        scale = min(max(scale, 0.1), 8.0)
        key = (doc_id, n, round(scale, 2))
        with self.use(doc_id) as doc:
            if key in self._cache:
                self._cache.move_to_end(key)
                return self._cache[key]
            page = self.page(doc, n)
            pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
            data = pix.tobytes("png")
            self._cache[key] = data
            while len(self._cache) > self.CACHE_SIZE:
                self._cache.popitem(last=False)
            return data

    # ---- text and search
    def page_text(self, doc_id: str, n: int) -> str:
        with self.use(doc_id) as doc:
            return self.page(doc, n).get_text("text")

    def page_lines(self, doc_id: str, n: int) -> list[list]:
        """Text lines of the page for building a selectable "text layer": [x0, y0, x1, y1, text] (unit: points).

        Only horizontal lines on unrotated pages; the rest are ignored for now.
        """
        with self.use(doc_id) as doc:
            page = self.page(doc, n)
            if page.rotation:
                return []
            flags = pymupdf.TEXT_PRESERVE_WHITESPACE | pymupdf.TEXT_MEDIABOX_CLIP
            lines = []
            for block in page.get_text("dict", flags=flags)["blocks"]:
                if block.get("type") != 0:
                    continue
                for line in block["lines"]:
                    dx, dy = line["dir"]
                    text = "".join(span["text"] for span in line["spans"])
                    if dx <= 0 or abs(dy) > 0.01 or not text.strip():
                        continue
                    x0, y0, x1, y1 = line["bbox"]
                    lines.append([round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2), text])
            return lines

    def search(self, doc_id: str, query: str, max_pages: int = 500) -> list[dict]:
        """List of pages containing the phrase, with a count and a text excerpt."""
        query = query.strip()
        if not query:
            return []
        results = []
        with self.use(doc_id) as doc:
            for i, page in enumerate(doc):
                hits = page.search_for(query)  # case-insensitive by default
                if not hits:
                    continue
                results.append({
                    "page": i + 1,
                    "count": len(hits),
                    "snippet": self._snippet(page.get_text("text"), query),
                })
                if len(results) >= max_pages:
                    break
        return results

    def page_hits(self, doc_id: str, n: int, query: str) -> list[list[float]]:
        """Rectangles where the phrase appears on one page (unit: points, in the rotated page's coordinate system)."""
        with self.use(doc_id) as doc:
            page = self.page(doc, n)
            rm = page.rotation_matrix
            rects = []
            for r in page.search_for(query.strip()):
                r = r * rm
                rects.append([round(r.x0, 2), round(r.y0, 2), round(r.x1, 2), round(r.y1, 2)])
            return rects

    @staticmethod
    def _snippet(text: str, query: str, radius: int = 40) -> str:
        flat = " ".join(text.split())
        i = flat.lower().find(query.lower())
        if i < 0:
            return ""
        start, end = max(0, i - radius), min(len(flat), i + len(query) + radius)
        return ("…" if start else "") + flat[start:end] + ("…" if end < len(flat) else "")
