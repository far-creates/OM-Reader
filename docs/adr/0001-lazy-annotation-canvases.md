# ADR 0001 — Allocate annotation canvases per page, not per document

Status: accepted · 2026-12-01

## Context

Opening a ~500-page A4 PDF in the browser viewer made the machine unresponsive.
`drawAllPages()` in `Code/static/js/plugins/annotations.js` ran on `doc:open`
and on every `zoom:change`, and called `drawPage()` for every `.page` element.
`drawPage()` creates two full-page `<canvas>` layers per page
(`ensureLayers`, `Code/static/js/plugins/annotations.js:180`) and sizes each to
the page box times `devicePixelRatio` (capped at 2). For 500 A4 pages at a
1280 px window that is a full-page bitmap per page before any page image is
fetched — gigabytes of backing store, reproduced as an OOM kill of the
renderer with zero page-image requests. Everything else in the viewer is lazy.

Constraints: single-user local app, no build step, no framework; the viewer
must keep annotations working on zoom, on reload of a page and on page load.

## Options

1. **Keep up-front allocation, cap the canvas size.** Cheap change, but still
   one bitmap pair per page in memory; only shifts the page count at which it
   fails.
2. **Lazy: draw only pages that already own canvases** (zoom re-sizes what is
   on screen; `page:load` creates them for a page that is scrolled to).
   Minimal diff, keeps the existing per-page canvas model, memory becomes
   proportional to pages on screen.
3. **Virtualise the page list** (render only visible pages in the DOM).
   Largest win, but rewrites scrolling, `goTo`, search hits and sidebar
   coupling — high regression risk for a bug fix.

## Decision

Option 2. `drawAllPages()` now iterates `#pages .page` and redraws only
elements that already contain an `.ann-canvas`; `page:load`
(`Code/static/js/plugins/annotations.js:478`, emitted from
`Code/static/js/app.js:346`) still calls `drawPage()` for each page as it
enters the document. Zoom behaviour is unchanged for pages that are loaded.

## Consequences

- Memory is proportional to loaded pages, not to `page_count`.
- Zoom no longer walks the whole document to size canvases.
- Pages not yet loaded have no canvas until `page:load`; any code that assumed
  a canvas exists on every page must be checked (currently only
  `syncActionButtons` and the undo/clear buttons, which read `state.page`).
- Rollback is a revert of one file: `git revert` on
  `Code/static/js/plugins/annotations.js`.

## Follow-up (not part of this ADR)

`Code/pdf_service.py:96` reads the whole file into RAM and
`Code/pdf_service.py:63-64` keeps `MAX_OPEN = 8` documents and a 48-entry page
cache without a byte budget. Phased plan: (1) `pymupdf.open(path)` for
memory-mapped reads, (2) `MAX_OPEN = 2`, (3) byte-capped cache cleared on zoom
change. Riskiest assumption in that plan: memory-mapped reads behave the same
for encrypted and damaged files.

## Riskiest assumption proved first

That the crash is driven by page count rather than by file size: 500 tiny
pages loaded fine, 300 A4 pages merely survived, 500 A4 pages OOM-killed the
renderer.
