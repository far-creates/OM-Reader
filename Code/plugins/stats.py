"""Sample plugin: document text statistics (word count and approximate reading time).

How plugins work:
  - server side: this file (adds a new route)
  - browser side: static/js/plugins/stats.js (a new tab in the sidebar)
"""
import re

from flask import jsonify

WORDS_PER_MINUTE = 200


def register(app, svc):
    @app.get("/api/doc/<doc_id>/stats")
    def doc_stats(doc_id):
        with svc.use(doc_id) as doc:
            per_page = [len(re.findall(r"\w+", page.get_text("text"))) for page in doc]
        total = sum(per_page)
        return jsonify(
            pages=len(per_page),
            words=total,
            minutes=max(1, round(total / WORDS_PER_MINUTE)) if total else 0,
            per_page=per_page,
        )
