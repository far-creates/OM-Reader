"""Sample hub.

This is illustrative data, not real research: the hub is stored with `is_sample = 1` and
the interface labels it "Sample" so it is never mistaken for a user's own literature.
It exists so the matrix, provenance drawer and canvas have something to demonstrate
before a real Gemini run; delete the hub from the hub menu when you have your own papers.
"""
from __future__ import annotations

from datetime import datetime, timezone

from . import db

FIELDS = [
    ("method", "Method", "text", "The core technique or approach.", []),
    ("sample", "Sample", "text", "Who or what was studied, with size.", []),
    ("design", "Design", "enum", "How the study was designed.",
     ["experimental", "observational", "meta-analysis", "review"]),
    ("effect", "Effect size", "number", "Reported effect size (Hedges g) if stated.", []),
    ("finding", "Key finding", "long", "The main reported result, in one sentence.", []),
    ("limit", "Limitation", "long", "The limitation the authors name.", []),
]

RESOURCES = [
    {
        "title": "Reading on screen versus paper: a meta-analysis of comprehension",
        "authors": "Sample data — Delacroix, M. & Okafor, T.",
        "year": 2023, "venue": "Review of Reading Research",
        "pages": [
            "Studies of digital reading have accumulated quickly, but effect sizes vary by text length and time pressure. [page 1] We pooled 54 experiments comparing screen and paper reading of the same expository texts.",
            "The pooled effect favoured paper, Hedges g = -0.21, 95% CI [-0.29, -0.13], with substantial heterogeneity (I² = 61%). [page 4] Effects were larger for longer texts and for readers under time pressure.",
            "Limitation: nearly all included studies used short laboratory sessions, so transfer to semester-long study is unknown. [page 9]",
        ],
    },
    {
        "title": "Metacognitive calibration when reading on tablets",
        "authors": "Sample data — Hargreaves, L. et al.",
        "year": 2022, "venue": "Journal of Applied Cognition",
        "pages": [
            "Undergraduates (N = 186) read two matched expository passages, one on paper and one on a tablet, and predicted their own test performance before each test. [page 3]",
            "Design: within-subject experiment with counterbalanced order; comprehension measured by inference questions scored blind to condition. [page 4]",
            "Readers over-predicted tablet comprehension by 9 percentage points while accuracy was lower, g = -0.18. [page 6] The authors attribute this to fluency cues that scrolling provides but paper does not.",
            "Limitation: a single 25-minute session in a lab, with no note-taking allowed. [page 8]",
        ],
    },
    {
        "title": "Annotation and recall: paper margins versus a PDF reader",
        "authors": "Sample data — Nowak, P. & Silva, R.",
        "year": 2021, "venue": "Computers & Education",
        "pages": [
            "We compared marginalia on paper with highlights and pinned notes in a PDF reader across N = 240 students over four weeks of a course. [page 2]",
            "Design: randomised controlled trial; both groups read identical PDFs, one printed. Recall was tested at one week and four weeks. [page 3]",
            "Highlighting in the reader produced more annotations (mean 41 vs 18) but no recall advantage at four weeks, g = 0.04. [page 7]",
            "Limitation: printing cost limited the paper group to a subset of readings. [page 11]",
        ],
    },
    {
        "title": "Scrolling versus paging: spatial memory for text location",
        "authors": "Sample data — Adeyemi, K.",
        "year": 2020, "venue": "Memory & Cognition",
        "pages": [
            "Readers located previously read statements faster when paging than when scrolling continuously. [page 1]",
            "Method: 96 participants read a 6,000-word text in one of four conditions (page, scroll, scroll with progress bar, page with page numbers). [page 2]",
            "Design: between-subjects experiment, response time as the primary measure. [page 3]",
            "Paging reduced location time by 340 ms, g = 0.41; adding page numbers to scrolling closed most of the gap. [page 5]",
            "Limitation: location time is a proxy for spatial memory, not for comprehension. [page 8]",
        ],
    },
    {
        "title": "Does a focused reading mode help students with dyslexia?",
        "authors": "Sample data — Petrova, A. & Lindqvist, J.",
        "year": 2024, "venue": "Journal of Learning Differences",
        "pages": [
            "A single-line focus mode that dims everything except the current paragraph was evaluated with 72 students with dyslexia. [page 2]",
            "Method: alternating-treatments design over six sessions, with reading speed and comprehension as outcomes. [page 3]",
            "Focus mode raised reading speed by 12% and comprehension scores by 0.3 SD, g = 0.30. [page 6] Gains persisted one week later.",
            "Limitation: the sample was recruited from one university support centre and may not generalise. [page 9]",
        ],
    },
    {
        "title": "AI assistance during reading: help or crutch?",
        "authors": "Sample data — Rahimi, S. et al.",
        "year": 2024, "venue": "Proceedings of Learning at Scale",
        "pages": [
            "We tested whether an inline question-answering assistant improved comprehension of primary research papers. [page 1]",
            "Method: 310 graduate students read four papers with the assistant on or off; a delayed test followed two weeks later. [page 2]",
            "Design: randomised experiment with a crossover, delayed post-test to measure retention. [page 3]",
            "With the assistant, immediate comprehension was higher (g = 0.35) but the advantage disappeared at two weeks (g = 0.02), suggesting offloading. [page 7]",
            "Limitation: the assistant was always available, so no condition tested occasional use. [page 10]",
        ],
    },
]


def build() -> dict:
    from . import service

    hub = service.create_hub(
        "Reading matrix",
        "Illustrative sample workspace. The papers, authors and numbers are invented to "
        "demonstrate the matrix — replace them with your own resources.")
    hub_id = hub["id"]
    template = hub["template"]
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")

    # Columns come from the same template the user can edit.
    service.save_template(hub_id, {
        "name": "Reading comprehension matrix",
        "instruction": "Extract only what the document states. If a value is absent, return null.",
        "fields": [{"key": k, "label": l, "type": t, "prompt": p, "options": o} for k, l, t, p, o in FIELDS],
    })

    with db.session() as conn:
        conn.execute("UPDATE hubs SET name = ?, note = ?, is_sample = 1, created_at = ?, updated_at = ? WHERE id = ?",
                     ("Reading matrix",
                      "Illustrative sample workspace. The papers, authors and numbers are invented to "
                      "demonstrate the matrix — replace them with your own resources.", now, now, hub_id))
        template = service._template(conn, hub_id)
        job_id = service._id()
        conn.execute(
            "INSERT INTO jobs (id, hub_id, template_id, template_version, model, state, message, total,"
            " finished_cells, created_at, started_at, finished_at) VALUES (?,?,?,?,?,'done',?,?,?,?,?,?)",
            (job_id, hub_id, template["id"], template["version"], "gemini-2.5-flash",
             "Sample run — no model was called.", len(RESOURCES) * len(template["fields"]),
             len(RESOURCES) * len(template["fields"]), now, now, now))

        for item in RESOURCES:
            rid = service._id()
            text = "\n\n".join(item["pages"])
            conn.execute(
                "INSERT INTO resources (id, hub_id, title, authors, year, venue, source_text, page_count, state, added_at)"
                " VALUES (?,?,?,?,?,?,?,?, 'done', ?)",
                (rid, hub_id, item["title"], item["authors"], item["year"], item["venue"], text,
                 len(item["pages"]), now))
            for field_key, value, quote, page, conf in _cells_for(item["title"]):
                conn.execute(
                    "INSERT INTO cells (id, job_id, resource_id, field_key, value, quote, page, confidence, model,"
                    " state, extracted_at) VALUES (?,?,?,?,?,?,?,?,?, 'done', ?)",
                    (service._id(), job_id, rid, field_key, value, quote, page, conf,
                     "gemini-2.5-flash", now))

        nodes = [
            ("note", "Thesis", "Paging beats scrolling for spatial memory — but is that comprehension?", "slate", 40, 40),
            ("cell", "Design gap", "Only one study tests retention beyond two weeks.", "amber", 340, 60),
            ("cell", "Dyslexia focus mode", "Focus mode: g = 0.30, persisted one week.", "teal", 60, 230),
            ("cell", "AI assistant", "Gain at once, gone at two weeks — offloading.", "rose", 340, 250),
            ("note", "Next step", "Import two of my own papers and run the same template.", "slate", 180, 420),
        ]
        ids = []
        for kind, label, detail, tone, x, y in nodes:
            nid = service._id()
            ids.append(nid)
            conn.execute(
                "INSERT INTO nodes (id, hub_id, kind, label, detail, tone, x, y, created_at)"
                " VALUES (?,?,?,?,?,?,?,?,?)", (nid, hub_id, kind, label, detail, tone, x, y, now))
        for a, b, label in ((0, 1, "questions"), (0, 2, "supports"), (0, 3, "complicates"), (1, 4, "next")):
            conn.execute("INSERT INTO edges (id, hub_id, source, target, label) VALUES (?,?,?,?,?)",
                         (service._id(), hub_id, ids[a], ids[b], label))
    return service.get_hub(hub_id)


def _cells_for(title: str):
    """(field_key, value, quote, page, confidence) rows for one sample resource."""
    quotes = {
        "Reading on screen versus paper: a meta-analysis of comprehension": [
            ("method", "Meta-analysis of 54 experiments comparing screen and paper reading", "We pooled 54 experiments comparing screen and paper reading of the same expository texts.", 1, 0.94),
            ("sample", "54 experiments, pooled", "We pooled 54 experiments.", 1, 0.9),
            ("design", "meta-analysis", "We pooled 54 experiments", 1, 0.96),
            ("effect", "-0.21", "Hedges g = -0.21, 95% CI [-0.29, -0.13]", 4, 0.92),
            ("finding", "Paper reading outperformed screens overall, with the gap widening for longer texts.", "The pooled effect favoured paper", 4, 0.88),
            ("limit", "Nearly all included studies used short laboratory sessions.", "nearly all included studies used short laboratory sessions", 9, 0.93),
        ],
        "Metacognitive calibration when reading on tablets": [
            ("method", "Within-subject comparison with performance predictions", "predicted their own test performance before each test", 3, 0.87),
            ("sample", "186 undergraduates", "Undergraduates (N = 186)", 3, 0.95),
            ("design", "experimental", "within-subject experiment with counterbalanced order", 4, 0.9),
            ("effect", "-0.18", "g = -0.18", 6, 0.84),
            ("finding", "Readers over-predicted tablet comprehension while scoring lower on it.", "over-predicted tablet comprehension by 9 percentage points", 6, 0.79),
            ("limit", "Single 25-minute lab session with no note-taking.", "a single 25-minute session in a lab", 8, 0.91),
        ],
        "Annotation and recall: paper margins versus a PDF reader": [
            ("method", "Marginalia on paper versus highlights and pinned notes in a PDF reader", "We compared marginalia on paper with highlights and pinned notes in a PDF reader", 2, 0.83),
            ("sample", "240 students over four weeks", "N = 240 students over four weeks", 2, 0.9),
            ("design", "experimental", "randomised controlled trial", 3, 0.88),
            ("effect", "0.04", "no recall advantage at four weeks, g = 0.04", 7, 0.86),
            ("finding", "The reader produced far more annotations but no recall advantage.", "more annotations (mean 41 vs 18) but no recall advantage", 7, 0.81),
            ("limit", "Printing cost limited the paper group to a subset of readings.", "Printing cost limited the paper group", 11, 0.9),
        ],
        "Scrolling versus paging: spatial memory for text location": [
            ("method", "Location-time comparison across paging and scrolling conditions", "Readers located previously read statements faster when paging", 1, 0.77),
            ("sample", "96 participants", "96 participants", 2, 0.93),
            ("design", "experimental", "between-subjects experiment", 3, 0.85),
            ("effect", "0.41", "g = 0.41", 5, 0.88),
            ("finding", "Paging cut location time by 340 ms; page numbers closed most of the gap.", "Paging reduced location time by 340 ms", 5, 0.8),
            ("limit", "Location time is a proxy for spatial memory, not comprehension.", "location time is a proxy for spatial memory, not for comprehension", 8, 0.92),
        ],
        "Does a focused reading mode help students with dyslexia?": [
            ("method", "Single-line focus mode that dims everything except the current paragraph", "A single-line focus mode that dims everything except the current paragraph", 2, 0.82),
            ("sample", "72 students with dyslexia", "72 students with dyslexia", 2, 0.94),
            ("design", "experimental", "alternating-treatments design over six sessions", 3, 0.8),
            ("effect", "0.30", "g = 0.30", 6, 0.87),
            ("finding", "Focus mode raised reading speed 12% and comprehension by 0.3 SD.", "Focus mode raised reading speed by 12%", 6, 0.78),
            ("limit", "Recruited from one university support centre, limiting generalisation.", "may not generalise", 9, 0.7),
        ],
        "AI assistance during reading: help or crutch?": [
            ("method", "Inline question-answering assistant during paper reading", "an inline question-answering assistant", 1, 0.85),
            ("sample", "310 graduate students, four papers each", "310 graduate students read four papers", 2, 0.92),
            ("design", "experimental", "randomised experiment with a crossover", 3, 0.89),
            ("effect", "0.02", "the advantage disappeared at two weeks (g = 0.02)", 7, 0.9),
            ("finding", "Immediate gains (g = 0.35) vanished by the two-week test.", "immediate comprehension was higher (g = 0.35)", 7, 0.83),
            ("limit", "The assistant was always available; occasional use was never tested.", "no condition tested occasional use", 10, 0.88),
        ],
    }
    return quotes.get(title, [])
