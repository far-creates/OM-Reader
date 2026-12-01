/* Main-reader page annotations plugin (v2.7).
 *
 * Brings Highlighter, Underline, Pencil (Draw), and Eraser directly to the main
 * PDF reader — matching the cropped focus view (shared colors, stroke sizes,
 * magnet snap-to-text-lines, multi-line snapping, undo, and per-PDF persistence).
 * Python half: plugins/annotations.py
 */
(() => {
  const { h, api, state, icon } = Reader;
  const $ = (sel, root = document) => root.querySelector(sel);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const PT = 96 / 72;
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

  const DEFAULT_HL = ['#ffe45c', '#7ee8a0', '#ff9ec7', '#86c8ff', '#ffb066'];
  const DEFAULT_INK = ['#d32f2f', '#1565c0', '#2e7d32', '#111111', '#f57c00'];
  const COLOR_PREF_KEY = 'pdfreader:annotation-colors';
  const SIZES = { hl: [7, 10, 13], pen: [1, 1.6, 2.6], ul: [1.2, 1.8, 2.8] };
  const SIZE_NAMES = ['Thin', 'Medium', 'Thick'];
  const TOOLS = [
    ['select', 'cursor', 'Select text (V)'],
    ['hl', 'highlighter', 'Highlighter (H)'],
    ['ul', 'underline', 'Underline (U)'],
    ['pen', 'pencil', 'Pencil / Draw (D)'],
    ['eraser', 'eraser', 'Eraser (E)'],
  ];
  const KEYS = { v: 'select', h: 'hl', u: 'ul', d: 'pen', e: 'eraser' };

  let HL_COLORS = [...DEFAULT_HL];
  let INK_COLORS = [...DEFAULT_INK];
  let hlColor = HL_COLORS[0];
  let inkColor = INK_COLORS[0];
  let tool = 'select';
  let sizeIdx = { hl: 1, pen: 1, ul: 1 };
  let snap = lsGet('pdfreader:snap') !== '0';

  let docHash = null;
  let pagesData = {};          // { "1": [stroke, ...], ... }
  const linesCache = new Map();
  let undoStack = [];
  let saveTimer = null;
  const ui = {};

  function loadColors() {
    try {
      const saved = JSON.parse(lsGet(COLOR_PREF_KEY) || '{}');
      const pick = (arr, defs) => defs.map((d, i) => (
        typeof arr?.[i] === 'string' && /^#[0-9a-f]{6}$/i.test(arr[i]) ? arr[i] : d
      ));
      HL_COLORS = pick(saved.highlight, DEFAULT_HL);
      INK_COLORS = pick(saved.ink, DEFAULT_INK);
    } catch { /* use defaults */ }
    if (!HL_COLORS.includes(hlColor)) hlColor = HL_COLORS[0];
    if (!INK_COLORS.includes(inkColor)) inkColor = INK_COLORS[0];
  }
  loadColors();

  // ---------------------------------------------------------------- Storage
  function saveNow(hash = docHash, data = pagesData, keepalive = false) {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!hash) return;
    fetch(`/api/annotations/${hash}`, {
      method: 'PUT', keepalive, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pages: data }),
    }).then((r) => { if (!r.ok) throw new Error(r.statusText); })
      .catch(() => Reader.toast('Could not save page annotations.'));
  }

  function saveSoon() {
    clearTimeout(saveTimer);
    const hash = docHash, data = pagesData;
    saveTimer = setTimeout(() => saveNow(hash, data), 600);
  }
  window.addEventListener('pagehide', () => { if (saveTimer) saveNow(docHash, pagesData, true); });

  const pageStrokes = (p) => (pagesData[String(p)] ||= []);
  const pxPerPt = () => (state.zoom / 100) * PT;
  const widthOf = (t) => SIZES[t][sizeIdx[t]];

  // ---------------------------------------------------------------- Toolbar inside #doc-bar-tools
  function buildToolbar() {
    const host = $('#doc-bar-tools');
    if (!host) return;
    ui.toolBtns = TOOLS.map(([id, ic, title]) => h('button', {
      class: 'fv-btn ann-btn', type: 'button', title, 'aria-label': title.replace(/\s*\(.*\)$/, ''),
      'data-tool': id, onclick: () => setTool(id),
    }, icon(ic)));

    ui.palette = h('div', { class: 'fv-palette' });
    ui.sizes = h('div', { class: 'fv-sizes', role: 'group', 'aria-label': 'Stroke size' },
      ...SIZE_NAMES.map((name, i) => h('button', {
        class: 'fv-size', type: 'button', title: name, 'aria-label': name, style: `--d:${[5, 8, 11][i]}px`,
        onclick: () => { sizeIdx[tool] = i; renderOpts(); },
      }, h('i'))));

    ui.snapBtn = h('button', {
      class: 'fv-btn ann-btn', type: 'button', title: 'Snap to text lines', 'aria-label': 'Snap to text lines',
      onclick: toggleSnap,
    }, icon('magnet'));

    ui.opts = h('div', { class: 'fv-opts ann-opts', hidden: '' },
      h('span', { class: 'ann-sep', role: 'separator' }),
      ui.palette, ui.sizes, ui.snapBtn);

    ui.undoBtn = h('button', {
      class: 'fv-btn ann-btn', type: 'button', title: 'Undo annotation (Ctrl+Z)', 'aria-label': 'Undo annotation',
      onclick: doUndo,
    }, icon('undo'));

    ui.clearBtn = h('button', {
      class: 'fv-btn ann-btn', type: 'button', title: 'Clear annotations on current page', 'aria-label': 'Clear page annotations',
      onclick: clearCurrentPage,
    }, icon('clear'));

    host.append(h('div', { class: 'ann-toolbar', role: 'toolbar', 'aria-label': 'Page annotation tools' },
      ...ui.toolBtns, ui.opts,
      h('span', { class: 'ann-sep', role: 'separator' }),
      ui.undoBtn, ui.clearBtn));

    setTool('select');
    syncActionButtons();
  }

  function setTool(t) {
    tool = t;
    ui.toolBtns?.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === t)));
    document.body.classList.toggle('annotating', t !== 'select');
    const pagesEl = $('#pages');
    if (pagesEl) pagesEl.dataset.annTool = t;
    renderOpts();
  }

  function renderOpts() {
    if (!ui.opts) return;
    const list = tool === 'hl' ? HL_COLORS : (tool === 'ul' || tool === 'pen') ? INK_COLORS : null;
    const cur = tool === 'hl' ? hlColor : inkColor;
    ui.opts.hidden = !list;
    ui.snapBtn.hidden = tool !== 'hl' && tool !== 'ul';
    ui.snapBtn.setAttribute('aria-pressed', String(snap));
    ui.snapBtn.title = `Snap to text lines: ${snap ? 'on' : 'off'}`;
    ui.palette.replaceChildren(...(list ?? []).map((c, idx) => h('button', {
      class: 'fv-sw', type: 'button', title: `Color ${idx + 1}`, 'aria-label': `Color ${idx + 1}`,
      'aria-pressed': String(c === cur), style: `--c:${c}`,
      onclick: () => { if (tool === 'hl') hlColor = c; else inkColor = c; renderOpts(); },
    })));
    [...ui.sizes.children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === sizeIdx[tool])));
  }

  function toggleSnap() {
    snap = !snap;
    lsSet('pdfreader:snap', snap ? '1' : '0');
    renderOpts();
    Reader.emit('annotation-snap:change', snap);
    Reader.toast(`Snap to text lines: ${snap ? 'on' : 'off'}`);
  }

  function syncActionButtons() {
    if (ui.undoBtn) ui.undoBtn.disabled = undoStack.length === 0;
    if (ui.clearBtn) ui.clearBtn.disabled = !state.doc || !(pagesData[String(state.page)]?.length);
  }

  async function clearCurrentPage() {
    if (!state.doc) return;
    const p = state.page;
    const list = pagesData[String(p)];
    if (!list?.length) return;
    if (!await Reader.confirm(`Delete all highlights and drawings on page ${p}?`, {
      title: 'Clear page drawings', confirmText: 'Delete all', danger: true,
    })) return;
    pushUndo(p);
    delete pagesData[String(p)];
    drawPage(p);
    saveSoon();
    syncActionButtons();
  }

  // ---------------------------------------------------------------- Page Canvas Layers
  function ensureLayers(pageEl) {
    let hl = $(':scope > .ann-hl', pageEl);
    let ink = $(':scope > .ann-ink', pageEl);
    let cap = $(':scope > .ann-capture', pageEl);
    if (!hl) {
      hl = h('canvas', { class: 'ann-canvas ann-hl' });
      ink = h('canvas', { class: 'ann-canvas ann-ink' });
      cap = h('div', { class: 'ann-capture' });
      pageEl.append(hl, ink, cap);
      bindPageCapture(pageEl, cap);
    }
    return { hl, ink, cap };
  }

  function drawPage(pageNum) {
    if (!state.doc) return;
    const pageEl = $(`#pages .page[data-index="${pageNum - 1}"]`);
    if (!pageEl) return;
    const { hl, ink } = ensureLayers(pageEl);
    const W = pageEl.clientWidth, H = pageEl.clientHeight;
    if (!W || !H) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const k = pxPerPt();
    for (const c of [hl, ink]) {
      const rw = Math.round(W * dpr), rh = Math.round(H * dpr);
      if (c.width !== rw || c.height !== rh) { c.width = rw; c.height = rh; }
    }
    const strokes = pagesData[String(pageNum)] || [];
    for (const [canvas, kinds] of [[hl, ['hl']], [ink, ['pen', 'ul']]]) {
      const ctx = canvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineJoin = 'round';
      for (const s of strokes) {
        if (!kinds.includes(s.t)) continue;
        const pts = s.p.map(([x, y]) => [x * W, y * H]);
        ctx.lineWidth = s.w * k;
        ctx.strokeStyle = s.c;
        ctx.lineCap = s.t === 'hl' ? 'butt' : 'round';
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        if (pts.length === 1) ctx.lineTo(pts[0][0] + 0.01, pts[0][1]);
        else if (s.t === 'pen' && pts.length > 2) {
          for (let i = 1; i < pts.length - 1; i++) {
            ctx.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
          }
          ctx.lineTo(pts.at(-1)[0], pts.at(-1)[1]);
        } else for (const [x, y] of pts.slice(1)) ctx.lineTo(x, y);
        ctx.stroke();
      }
    }
  }

  function drawAllPages() {
    if (!state.doc) return;
    // Only pages that already own canvases (visited/loaded) — sizing a canvas per
    // page up front allocates a full-page bitmap for every page in the document.
    document.querySelectorAll('#pages .page').forEach((el) => {
      if (el.querySelector('.ann-canvas')) drawPage(+el.dataset.index + 1);
    });
    syncActionButtons();
  }

  // ---------------------------------------------------------------- Text-line Snapping & Shaping
  async function ensureLines(pageNum) {
    if (linesCache.has(pageNum)) return linesCache.get(pageNum);
    if (!state.doc) return [];
    const docId = state.doc.id;
    try {
      const { lines } = await api(`/api/doc/${docId}/page/${pageNum}/lines`);
      if (state.doc?.id === docId) linesCache.set(pageNum, lines);
      return lines;
    } catch { return []; }
  }

  const underY = ([, ly0, , ly1]) => ly1 - (ly1 - ly0) * 0.12;
  const isRTL = (text) => /[\u0590-\u08FF]/.test(text || '');

  function findLine(lines, xa, xb, y, under = false) {
    let best = null, bestD = Infinity;
    for (const L of lines) {
      const [lx0, ly0, lx1, ly1] = L;
      if (lx1 < xa - 2 || lx0 > xb + 2) continue;
      const d = Math.abs(y - (under ? underY(L) : (ly0 + ly1) / 2));
      if (d <= (ly1 - ly0) * (under ? 0.6 : 0.75) && d < bestD) { best = L; bestD = d; }
    }
    return best;
  }

  function shapePageStrokes(pageNum, t, raw, W, H) {
    const base = widthOf(t);
    if (t === 'pen' || raw.length < 2) return [{ p: raw, w: base }];
    const [pw, ph] = state.doc.pages[pageNum - 1];
    const toPt = ([nx, ny]) => [nx * pw, ny * ph];
    const toNorm = ([px, py]) => [px / pw, py / ph];
    const lines = linesCache.get(pageNum) || [];
    const k = pxPerPt();

    if (snap && lines.length) {
      const sorted = [...lines].sort((a, b) => (Math.abs(a[1] - b[1]) > 3 ? a[1] - b[1] : a[0] - b[0]));
      const under = t === 'ul';
      const nearest = (pt) => {
        let best = -1, bestScore = Infinity;
        for (let i = 0; i < sorted.length; i++) {
          const L = sorted[i], [lx0, ly0, lx1, ly1] = L;
          const refY = under ? underY(L) : (ly0 + ly1) / 2;
          const dy = Math.abs(pt[1] - refY);
          const dx = pt[0] < lx0 ? lx0 - pt[0] : pt[0] > lx1 ? pt[0] - lx1 : 0;
          const score = dy * 2 + dx * 0.25;
          if (dy <= (ly1 - ly0) * 1.1 && score < bestScore) { best = i; bestScore = score; }
        }
        return best;
      };
      const A = toPt(raw[0]), B = toPt(raw.at(-1));
      const iA = nearest(A), iB = nearest(B);
      if (iA >= 0 && iB >= 0 && iA !== iB) {
        const fwd = iA < iB, sIdx = fwd ? iA : iB, eIdx = fwd ? iB : iA;
        const sPt = fwd ? A : B, ePt = fwd ? B : A;
        const out = [];
        for (let i = sIdx; i <= eIdx; i++) {
          const L = sorted[i], [lx0, ly0, lx1, ly1, text] = L;
          const rtl = isRTL(text);
          let xa = lx0, xb = lx1;
          if (i === sIdx) { if (rtl) xb = clamp(sPt[0], lx0, lx1); else xa = clamp(sPt[0], lx0, lx1); }
          else if (i === eIdx) { if (rtl) xa = clamp(ePt[0], lx0, lx1); else xb = clamp(ePt[0], lx0, lx1); }
          if (Math.abs(xb - xa) < 1) continue;
          const yy = under ? underY(L) : (ly0 + ly1) / 2;
          const w = under ? base : Math.min(base, (ly1 - ly0) * 1.05);
          out.push({ p: [toNorm([xa, yy]), toNorm([xb, yy])], w });
        }
        if (out.length) return out;
      }
    }

    const first = raw[0], last = raw.at(-1), ys = raw.map((q) => q[1]);
    if (t === 'ul') {
      const flat = Math.abs(last[1] - first[1]) * H < Math.abs(last[0] - first[0]) * W * 0.12;
      if (!flat) return [{ p: [first, last], w: base }];
      const y = (first[1] + last[1]) / 2;
      let a = [first[0], y], b = [last[0], y];
      if (snap && lines.length) {
        const A = toPt(a), B = toPt(b);
        const hit = findLine(lines, Math.min(A[0], B[0]), Math.max(A[0], B[0]), A[1], true);
        if (hit) {
          const yy = underY(hit), xa = clamp(A[0], hit[0], hit[2]), xb = clamp(B[0], hit[0], hit[2]);
          if (Math.abs(xb - xa) >= 1) { a = toNorm([xa, yy]); b = toNorm([xb, yy]); }
        }
      }
      return [{ p: [a, b], w: base }];
    }

    if ((Math.max(...ys) - Math.min(...ys)) * H > base * k * 0.8) return [{ p: raw, w: base }];
    const y = ys.reduce((s, v) => s + v, 0) / ys.length;
    let a = [first[0], y], b = [last[0], y], w = base;
    if (snap && lines.length) {
      const A = toPt(a), B = toPt(b);
      const hit = findLine(lines, Math.min(A[0], B[0]), Math.max(A[0], B[0]), A[1], false);
      if (hit) {
        const cy = (hit[1] + hit[3]) / 2, xa = clamp(A[0], hit[0], hit[2]), xb = clamp(B[0], hit[0], hit[2]);
        if (Math.abs(xb - xa) >= 1) {
          a = toNorm([xa, cy]); b = toNorm([xb, cy]);
          w = Math.min(base, (hit[3] - hit[1]) * 1.05);
        }
      }
    }
    return [{ p: [a, b], w }];
  }

  // ---------------------------------------------------------------- Undo & Eraser
  function pushUndo(pageNum) {
    undoStack.push({ page: pageNum, data: JSON.stringify(pagesData[String(pageNum)] || []) });
    if (undoStack.length > 60) undoStack.shift();
    syncActionButtons();
  }

  function doUndo() {
    if (!undoStack.length) return;
    const prev = undoStack.pop();
    const list = JSON.parse(prev.data);
    if (list.length) pagesData[String(prev.page)] = list;
    else delete pagesData[String(prev.page)];
    drawPage(prev.page);
    saveSoon();
    syncActionButtons();
  }

  function segDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const t = len2 ? clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1) : 0;
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  function eraseAt(pageNum, [nx, ny], W, H) {
    const list = pagesData[String(pageNum)];
    if (!list?.length) return false;
    const px = nx * W, py = ny * H, k = pxPerPt(), before = list.length;
    pagesData[String(pageNum)] = list.filter((s) => {
      const thr = Math.max(8, s.w * k / 2 + 6);
      const pts = s.p.map(([x, y]) => [x * W, y * H]);
      if (pts.length === 1) return Math.hypot(px - pts[0][0], py - pts[0][1]) > thr;
      return !pts.slice(1).some(([x, y], i) => segDist(px, py, pts[i][0], pts[i][1], x, y) <= thr);
    });
    if (!pagesData[String(pageNum)].length) delete pagesData[String(pageNum)];
    if ((pagesData[String(pageNum)]?.length || 0) === before) return false;
    drawPage(pageNum);
    return true;
  }

  function bindPageCapture(pageEl, cap) {
    cap.addEventListener('pointerdown', (e) => {
      if (!state.doc || e.button !== 0 || tool === 'select' || document.body.classList.contains('cropping')) return;
      e.preventDefault();
      e.stopPropagation();
      const pageNum = +pageEl.dataset.index + 1;
      ensureLines(pageNum);
      cap.setPointerCapture(e.pointerId);
      const r = pageEl.getBoundingClientRect(), W = r.width, H = r.height;
      const pos = (ev) => [clamp((ev.clientX - r.left) / W, 0, 1), clamp((ev.clientY - r.top) / H, 0, 1)];
      const dist = (a, b) => Math.hypot((a[0] - b[0]) * W, (a[1] - b[1]) * H);
      const t = tool, first = pos(e), raw = [first];
      const color = t === 'hl' ? hlColor : inkColor;
      pushUndo(pageNum);
      let activeCount = 0, changed = false;
      const strokes = pageStrokes(pageNum);

      if (t === 'eraser') changed = eraseAt(pageNum, first, W, H);
      else { strokes.push({ t, c: color, w: widthOf(t), p: [first] }); activeCount = 1; }

      const apply = () => {
        const shaped = shapePageStrokes(pageNum, t, raw, W, H);
        const list = pageStrokes(pageNum);
        list.splice(list.length - activeCount, activeCount, ...shaped.map((s) => ({ t, c: color, w: s.w, p: s.p })));
        activeCount = shaped.length;
        drawPage(pageNum);
      };
      const move = (ev) => {
        const batch = ev.getCoalescedEvents?.() ?? [];
        for (const c of batch.length ? batch : [ev]) {
          const p = pos(c);
          if (t === 'eraser') { if (eraseAt(pageNum, p, W, H)) changed = true; }
          else if (dist(p, raw.at(-1)) >= 0.6) raw.push(p);
        }
        if (t !== 'eraser') apply();
      };
      const up = (ev) => {
        cap.removeEventListener('pointermove', move);
        cap.removeEventListener('pointerup', up);
        cap.removeEventListener('pointercancel', up);
        const p = pos(ev);
        if (t === 'eraser') { if (eraseAt(pageNum, p, W, H)) changed = true; }
        else if (dist(p, raw.at(-1)) >= 0.3) raw.push(p);
        if (t !== 'eraser') {
          const tiny = raw.length < 2 || dist(raw[0], raw.at(-1)) < 4;
          const list = pageStrokes(pageNum);
          if (tiny && t !== 'pen') list.splice(list.length - activeCount, activeCount);
          else {
            if (t === 'pen' && raw.length === 1) raw.push([...first]);
            apply();
            changed = true;
          }
          if (!list.length) delete pagesData[String(pageNum)];
          drawPage(pageNum);
        }
        if (changed) saveSoon(); else undoStack.pop();
        syncActionButtons();
      };
      cap.addEventListener('pointermove', move);
      cap.addEventListener('pointerup', up);
      cap.addEventListener('pointercancel', up);
    });
  }

  // ---------------------------------------------------------------- Events & Shortcuts
  Reader.on('doc:open', (info) => {
    if (saveTimer) saveNow();
    docHash = info.hash;
    pagesData = {};
    linesCache.clear();
    undoStack = [];
    setTool('select');
    syncActionButtons();
    api(`/api/annotations/${info.hash}`)
      .then(({ pages }) => { if (docHash === info.hash) { pagesData = pages || {}; drawAllPages(); } })
      .catch(() => Reader.toast('Could not read page annotations.'));
  });

  Reader.on('doc:close', () => {
    if (saveTimer) saveNow();
    docHash = null;
    pagesData = {};
    linesCache.clear();
    undoStack = [];
    setTool('select');
    syncActionButtons();
  });

  Reader.on('zoom:change', drawAllPages);
  Reader.on('page:load', (n) => drawPage(n));
  Reader.on('page:change', syncActionButtons);
  Reader.on('annotation-colors:change', () => { loadColors(); renderOpts(); });
  Reader.on('annotation-snap:change', (val) => { snap = Boolean(val); renderOpts(); });

  document.addEventListener('keydown', (e) => {
    if (!state.doc || document.body.classList.contains('focus-open') || document.body.classList.contains('notebook-open') || document.body.classList.contains('pomo-open')) return;
    if (document.querySelector('dialog[open]') || document.querySelector('.ctx-menu')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.target.matches('input, textarea')) {
      if (undoStack.length) { e.preventDefault(); doUndo(); }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.matches('input, textarea, select')) return;
    if (e.key === 'Escape' && tool !== 'select') { setTool('select'); e.preventDefault(); return; }
    const nextTool = KEYS[e.key.toLowerCase()];
    if (nextTool) { setTool(nextTool); e.preventDefault(); }
  });

  Reader.annotations = { get tool() { return tool; }, setTool };
  buildToolbar();
})();
