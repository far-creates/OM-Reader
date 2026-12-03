/* PDF reader — browser logic.
 *
 * Structure:
 *   1) helpers and API (Reader)
 *   2) page display (continuous scrolling with lazy loading)
 *   3) sidebar tabs (pages, outline, search, text)
 *   4) toolbar, shortcuts, theme, drag & drop
 *   5) startup and plugin loading
 *
 * Plugins (static/js/plugins/*.js) have access to the global `Reader` object.
 */
(() => {
  'use strict';

  // ================================================================ 1) Helpers
  const PT = 96 / 72;                                  // point → CSS pixels at 100% zoom
  const ZOOM_STEPS = [25, 50, 75, 100, 125, 150, 200, 300, 400];
  const ZOOM_PRESETS = [50, 75, 100, 125, 150, 200, 300];

  const $ = (sel, root = document) => root.querySelector(sel);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  /** Simple DOM element builder: h('div', {class:'x', onclick: fn}, child1, 'text') */
  function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    }
    el.append(...kids);
    return el;
  }

  async function api(path, opts) {
    const res = await fetch(path, opts);
    let data = null;
    try { data = await res.json(); } catch { /* non-JSON body */ }
    if (!res.ok) {
      const err = new Error(data?.error || res.statusText);
      err.status = res.status;
      err.code = data?.code;
      throw err;
    }
    return data;
  }

  const els = {
    viewer: $('#viewer'), pages: $('#pages'), tabs: $('#tabs'), panels: $('#panels'),
    docBar: $('#doc-bar'), docBarMeta: $('#doc-bar-meta'),
    filename: $('#filename'), pageInput: $('#page-input'), pageCount: $('#page-count'),
    zoomSelect: $('#zoom-select'), zoomCustom: $('#zoom-custom'),
    file: $('#file'), toast: $('#toast'),
  };

  const state = {
    doc: null,            // info about the open document (output of /api/open)
    page: 1,              // current page (1-based)
    zoom: 100,            // percent
    zoomMode: 'width',    // 'width' | 'page' | 'custom'
    query: '',
    hitPages: new Set(),
    tab: null,
  };

  // Events: Reader.on('doc:open' | 'page:change' | 'zoom:change', fn)
  const listeners = {};
  const Reader = {
    state, api, h, $,
    on(name, fn) { (listeners[name] ||= []).push(fn); },
    emit(name, data) {
      for (const fn of listeners[name] || []) {
        try { fn(data); } catch (e) { console.error(`[${name}]`, e); }
      }
    },
    addTab, setTabTitle, addContextAction, goTo, toast, openFile, openLibraryFile, closeDoc,
    confirm: showConfirm, prompt: showPrompt,
  };
  window.Reader = Reader;

  // ---- Icons (line style, 24×24). Plugins: Reader.icon('highlighter')
  const ICONS = {
    cursor: '<path d="M17 22h-1a4 4 0 0 1-4-4V6a4 4 0 0 1 4-4h1"/><path d="M7 22h1a4 4 0 0 0 4-4v-1"/><path d="M7 2h1a4 4 0 0 1 4 4v1"/>',
    highlighter: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
    pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
    underline: '<path d="M6 4v6a6 6 0 0 0 12 0V4"/><path d="M4 20h16"/>',
    eraser: '<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><path d="M10 11v6M14 11v6"/>',
    magnet: '<path d="m6 15-4-4 6.75-6.77a7.79 7.79 0 0 1 11 11L13 22l-4-4 6.39-6.36a2.14 2.14 0 0 0-3-3L6 15"/><path d="m5 8 4 4"/><path d="m12 15 4 4"/>',
    crop: '<path d="M6 2v14a2 2 0 0 0 2 2h14M2 6h14a2 2 0 0 1 2 2v14"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
    textlines: '<path d="M21 6H3M15 12H3M17 18H3"/>',
    clear: '<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6M9 9l6 6"/>',
    back: '<path d="m12 19-7-7 7-7M19 12H5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    send: '<path d="m5 12 7-7 7 7M12 19V5"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    sparkles: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4M22 5h-4M4 17v2M5 18H3"/>',
    notebook: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/><path d="M12 7v6M9 10h6"/>',
    note: '<path d="M15 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h6M8 13h8M8 17h5"/>',
    eye: '<path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c4.5 0 8.3 2.7 9.94 6.65a1 1 0 0 1 0 .7 10.8 10.8 0 0 1-1.36 2.33"/><path d="M6.61 6.61A10.7 10.7 0 0 0 2.06 11.65a1 1 0 0 0 0 .7C3.7 16.3 7.5 19 12 19a10.6 10.6 0 0 0 5.39-1.61"/><path d="m2 2 20 20"/>',
    board: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    chevronUp: '<path d="m18 15-6-6-6 6"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5"/><path d="M9 2h6"/><path d="M12 2v3"/>',
    play: '<polygon points="6 4 20 12 6 20 6 4"/>',
    pause: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
    reset: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
    flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
    volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
    volumeOff: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>',
    calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    chart: '<path d="M3 3v18h18"/><path d="M7 16v-5M12 16V7M17 16v-3"/>',
  };
  const SVG_NS = 'http://www.w3.org/2000/svg';
  Reader.icon = (name) => {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = ICONS[name] ?? '';
    return svg;
  };

  let libraryFiles = [];
  let libraryFolder = '';
  let activeLibraryPath = '';

  let toastTimer;
  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 3200);
  }

  /** Styled modal confirmation dialog replacing window.confirm(). */
  function showConfirm(message, { title = 'Confirm', confirmText = 'Confirm', cancelText = 'Cancel', danger = false } = {}) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        if (dlg.open) dlg.close();
        dlg.remove();
        resolve(val);
      };
      const closeBtn = h('button', { class: 'icon-btn', type: 'button', title: 'Close', 'aria-label': 'Close', onclick: () => finish(false) }, Reader.icon('x'));
      const cancelBtn = h('button', { class: 'btn', type: 'button', text: cancelText, onclick: () => finish(false) });
      const okBtn = h('button', { class: `btn ${danger ? 'danger-primary' : 'primary'}`, type: 'button', text: confirmText, onclick: () => finish(true) });
      const dlg = h('dialog', { class: 'modal popup-dialog', 'aria-label': title },
        h('header', { class: 'modal-head' }, h('h2', { text: title }), closeBtn),
        h('div', { class: 'modal-body' },
          h('p', { class: 'popup-message', text: message }),
          h('div', { class: 'popup-actions' }, cancelBtn, okBtn)));
      dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); });
      dlg.addEventListener('click', (e) => { if (e.target === dlg) finish(false); });
      document.body.append(dlg);
      dlg.showModal();
      (danger ? cancelBtn : okBtn).focus();
    });
  }

  /** Styled modal input dialog replacing window.prompt(). */
  function showPrompt(message, defaultValue = '', { title = 'Enter value', placeholder = '', confirmText = 'OK', cancelText = 'Cancel', type = 'text' } = {}) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        if (dlg.open) dlg.close();
        dlg.remove();
        resolve(val);
      };
      const input = h('input', {
        class: 'popup-input', type, value: defaultValue, placeholder,
        'aria-label': title, autocomplete: type === 'password' ? 'off' : 'on',
      });
      const closeBtn = h('button', { class: 'icon-btn', type: 'button', title: 'Close', 'aria-label': 'Close', onclick: () => finish(null) }, Reader.icon('x'));
      const cancelBtn = h('button', { class: 'btn', type: 'button', text: cancelText, onclick: () => finish(null) });
      const okBtn = h('button', { class: 'btn primary', type: 'submit', text: confirmText });
      const form = h('form', {
        class: 'modal-body',
        onsubmit: (e) => { e.preventDefault(); finish(input.value); },
      },
        h('p', { class: 'popup-message', text: message }),
        input,
        h('div', { class: 'popup-actions' }, cancelBtn, okBtn));
      const dlg = h('dialog', { class: 'modal popup-dialog', 'aria-label': title },
        h('header', { class: 'modal-head' }, h('h2', { text: title }), closeBtn),
        form);
      dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); });
      dlg.addEventListener('click', (e) => { if (e.target === dlg) finish(null); });
      document.body.append(dlg);
      dlg.showModal();
      input.focus();
      if (type !== 'password') input.select();
    });
  }

  // ================================================================ 2) Page display
  let pageEls = [];
  let observer = null;
  let layoutKey = '';

  const pxPerPt = () => (state.zoom / 100) * PT;

  async function openFile(file, password = '') {
    activeLibraryPath = '';
    const body = new FormData();
    body.append('file', file);
    body.append('password', password);
    try {
      loadDoc(await api('/api/open', { method: 'POST', body }));
    } catch (err) {
      if (err.code === 'password_required' || err.code === 'wrong_password') {
        const msg = err.code === 'wrong_password'
          ? 'Wrong password. Try again:'
          : 'This file is password-protected. Enter the password:';
        const pw = await showPrompt(msg, '', { title: 'Password required', type: 'password', placeholder: 'Enter PDF password', confirmText: 'Open' });
        if (pw !== null) return openFile(file, pw);
      } else {
        toast(err.message);
      }
    }
  }

  function loadDoc(info) {
    if (state.doc && state.doc.id !== info.id) {
      savePosition();
      api(`/api/doc/${state.doc.id}`, { method: 'DELETE' }).catch(() => {});
    }
    if (info.library_path) activeLibraryPath = info.library_path;
    state.doc = info;
    state.page = 1;
    state.query = '';
    state.hitPages = new Set();

    document.title = `${info.filename} — OM PDF Reader`;
    els.filename.textContent = info.filename;
    els.filename.title = info.title ? `${info.filename}\n${info.title}` : info.filename;
    els.pageCount.textContent = info.page_count;
    els.pageInput.max = info.page_count;
    els.pageInput.value = 1;
    if (els.docBarMeta) els.docBarMeta.textContent = `Page 1 of ${info.page_count}`;
    document.body.classList.add('has-doc');

    const saved = loadPosition(info.hash);
    if (saved) { state.zoomMode = saved.mode; state.zoom = saved.zoom; }

    buildPages();
    applyZoom();
    els.viewer.scrollTop = 0;
    if (saved?.page > 1) goTo(saved.page);
    else updateCurrent();

    Reader.emit('doc:open', info);
    refreshActiveTab();
    els.viewer.focus({ preventScroll: true });
  }

  function closeDoc() {
    if (!state.doc) return;
    savePosition();
    api(`/api/doc/${state.doc.id}`, { method: 'DELETE' }).catch(() => {});
    observer?.disconnect();
    observer = null;
    layoutKey = '';
    pageEls = [];
    els.pages.replaceChildren();

    state.doc = null;
    state.page = 1;
    state.query = '';
    state.hitPages = new Set();
    activeLibraryPath = '';

    document.title = 'OM PDF Reader';
    els.filename.textContent = '';
    els.filename.title = '';
    if (els.docBarMeta) els.docBarMeta.textContent = '';
    els.pageCount.textContent = '–';
    els.pageInput.value = 1;
    els.pageInput.removeAttribute('max');
    document.body.classList.remove('has-doc');

    Reader.emit('doc:close');
    renderLibraryList();
    refreshActiveTab();
  }

  function buildPages() {
    layoutKey = '';
    observer?.disconnect();
    pageEls = state.doc.pages.map((_, i) =>
      h('div', { class: 'page', 'data-index': i }, h('div', { class: 'hl' })));
    els.pages.replaceChildren(...pageEls);
  }

  function layoutPages() {
    const cur = pageEls[state.page - 1];
    const frac = cur ? (els.viewer.scrollTop - cur.offsetTop) / Math.max(1, cur.offsetHeight) : 0;

    const k = pxPerPt();
    state.doc.pages.forEach(([w, hgt], i) => {
      const el = pageEls[i];
      el.style.width = `${w * k}px`;
      el.style.height = `${hgt * k}px`;
      resetPage(i);
    });

    if (cur) els.viewer.scrollTop = cur.offsetTop + frac * cur.offsetHeight;
    observePages();
  }

  function observePages() {
    observer?.disconnect();
    observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const i = +e.target.dataset.index;
        if (e.isIntersecting) loadPage(i); else resetPage(i);
      }
    }, { root: els.viewer, rootMargin: '900px 0px' });
    pageEls.forEach((el) => observer.observe(el));
  }

  function loadPage(i) {
    const el = pageEls[i];
    if (!el || el.dataset.loaded) return;
    el.dataset.loaded = '1';
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const scale = +(pxPerPt() * dpr).toFixed(2);
    const img = h('img', { alt: `Page ${i + 1}`, draggable: 'false' });
    img.src = `/api/doc/${state.doc.id}/page/${i + 1}.png?scale=${scale}`;
    el.prepend(img);
    loadHighlights(i);
    loadTextLayer(i);
    Reader.emit('page:load', i + 1);
  }

  function resetPage(i) {
    const el = pageEls[i];
    if (!el || !el.dataset.loaded) return;
    delete el.dataset.loaded;
    const img = $('img', el);
    if (img) { img.src = ''; img.remove(); }
    $('.hl', el).replaceChildren();
    $('.text-layer', el)?.remove();
  }

  /** Invisible text layer over the page image, so text can be selected and copied. */
  async function loadTextLayer(i) {
    const el = pageEls[i];
    const key = layoutKey;
    let lines;
    try {
      ({ lines } = await api(`/api/doc/${state.doc.id}/page/${i + 1}/lines`));
    } catch { return; }                                   // document was closed
    if (!el.dataset.loaded || key !== layoutKey || !lines.length) return;

    const k = pxPerPt();
    const spans = lines.map(([x0, y0, x1, y1, text]) => {
      const s = h('span', { text, dir: 'auto' });
      s.style.cssText = `left:${x0 * k}px;top:${y0 * k}px;font-size:${(y1 - y0) * k}px`;
      s.dataset.w = String((x1 - x0) * k);
      return s;
    });
    const layer = h('div', { class: 'text-layer' });
    for (const s of spans) layer.append(s, document.createElement('br'));
    el.append(layer);

    // Match the real width of each line to its expected width; read everything first, then write.
    const widths = spans.map((s) => s.getBoundingClientRect().width);
    spans.forEach((s, j) => {
      if (widths[j] > 0) s.style.transform = `scaleX(${+s.dataset.w / widths[j]})`;
    });
  }

  // ---- Zoom
  function fitZoom(mode) {
    const [w, hgt] = state.doc.pages[0];
    const availW = els.viewer.clientWidth - 48;
    const availH = els.viewer.clientHeight - 32;
    if (availW <= 0 || availH <= 0) return state.zoom;
    const byWidth = availW / (w * PT);
    const z = mode === 'page' ? Math.min(byWidth, availH / (hgt * PT)) : byWidth;
    return clamp(z * 100, 10, 500);
  }

  function applyZoom() {
    if (!state.doc) return;
    state.zoom = state.zoomMode === 'custom' ? state.zoom : Math.round(fitZoom(state.zoomMode));
    syncZoomUI();
    const key = `${state.doc.id}:${state.zoom}`;
    if (key === layoutKey) return;
    layoutKey = key;
    layoutPages();
    Reader.emit('zoom:change', state.zoom);
    savePosition();
  }

  function syncZoomUI() {
    const sel = els.zoomSelect;
    const label = (mode, text) => {
      $(`option[value="${mode}"]`, sel).textContent = state.zoomMode === mode ? `${text} (${state.zoom}%)` : text;
    };
    label('width', 'Fit width');
    label('page', 'Fit page');

    els.zoomCustom.hidden = true;
    if (state.zoomMode !== 'custom') { sel.value = state.zoomMode; return; }
    if (ZOOM_PRESETS.includes(state.zoom)) { sel.value = String(state.zoom); return; }
    els.zoomCustom.value = String(state.zoom);
    els.zoomCustom.textContent = `${state.zoom}%`;
    els.zoomCustom.hidden = false;
    sel.value = String(state.zoom);
  }

  function setZoom(mode, value) {
    state.zoomMode = mode;
    if (mode === 'custom') state.zoom = value;
    applyZoom();
  }

  function stepZoom(dir) {
    const cur = state.zoom;
    const next = dir > 0
      ? ZOOM_STEPS.find((z) => z > cur + 0.5)
      : [...ZOOM_STEPS].reverse().find((z) => z < cur - 0.5);
    if (next) setZoom('custom', next);
  }

  // ---- Current page and navigation
  function goTo(n) {
    if (!state.doc) return;
    n = clamp(Math.round(+n) || 1, 1, state.doc.page_count);
    const barH = els.docBar?.offsetHeight || 0;
    els.viewer.scrollTo({ top: Math.max(0, pageEls[n - 1].offsetTop - barH - 12) });
    setCurrent(n);
  }

  function setCurrent(n) {
    if (n === state.page) return;
    state.page = n;
    els.pageInput.value = n;
    if (els.docBarMeta && state.doc) els.docBarMeta.textContent = `Page ${n} of ${state.doc.page_count}`;
    Reader.emit('page:change', n);
    savePositionSoon();
  }

  /** The page with the most visible area is the current page. */
  function updateCurrent() {
    if (!state.doc || !pageEls.length) return;
    const barH = els.docBar?.offsetHeight || 0;
    const top = els.viewer.scrollTop + barH;
    const bottom = top + els.viewer.clientHeight;
    let lo = 0, hi = pageEls.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const p = pageEls[mid];
      if (p.offsetTop + p.offsetHeight > top) hi = mid; else lo = mid + 1;
    }
    let best = lo, bestVisible = -1;
    for (let i = lo; i < pageEls.length; i++) {
      const p = pageEls[i];
      if (p.offsetTop >= bottom) break;
      const visible = Math.min(bottom, p.offsetTop + p.offsetHeight) - Math.max(top, p.offsetTop);
      if (visible > bestVisible) { bestVisible = visible; best = i; }
    }
    setCurrent(best + 1);
  }

  let scrollQueued = false;
  els.viewer.addEventListener('scroll', () => {
    if (scrollQueued) return;
    scrollQueued = true;
    requestAnimationFrame(() => { scrollQueued = false; updateCurrent(); });
  }, { passive: true });

  new ResizeObserver(debounce(() => {
    if (state.doc && state.zoomMode !== 'custom') applyZoom();
  }, 120)).observe(els.viewer);

  // ---- Saving the last position of each file (by content hash)
  const posKey = (hash) => `pdfreader:pos:${hash}`;
  function loadPosition(hash) {
    try { return JSON.parse(localStorage.getItem(posKey(hash))); } catch { return null; }
  }
  function savePosition() {
    if (!state.doc) return;
    try {
      localStorage.setItem(posKey(state.doc.hash),
        JSON.stringify({ page: state.page, mode: state.zoomMode, zoom: state.zoom }));
    } catch { /* storage full or disabled */ }
  }
  const savePositionSoon = debounce(savePosition, 400);

  // ---- Highlighting search results
  async function loadHighlights(i) {
    const el = pageEls[i];
    const layer = $('.hl', el);
    layer.replaceChildren();
    const q = state.query;
    if (!q || !state.hitPages.has(i + 1)) return;
    try {
      const { rects } = await api(`/api/doc/${state.doc.id}/page/${i + 1}/search?q=${encodeURIComponent(q)}`);
      if (q !== state.query || !el.dataset.loaded) return;
      const k = pxPerPt();
      layer.replaceChildren(...rects.map(([x0, y0, x1, y1]) => h('i', {
        style: `left:${x0 * k}px;top:${y0 * k}px;width:${(x1 - x0) * k}px;height:${(y1 - y0) * k}px`,
      })));
    } catch { /* document was closed */ }
  }

  function refreshHighlights() {
    pageEls.forEach((el, i) => { if (el.dataset.loaded) loadHighlights(i); });
  }

  async function chooseLibraryFolder() {
    try {
      const result = await api('/api/library/pick', { method: 'POST' });
      if (result.cancelled) return;
      libraryFiles = result.files || [];
      libraryFolder = result.folder_path || result.folder || '';
      activeLibraryPath = '';
      if (!libraryFiles.length) toast('No PDF files found in this folder.');
      else toast(`${libraryFiles.length} PDF file(s) found.`);
      showTab('library');
    } catch (err) { toast(err.message); }
  }

  async function openLibraryFile(relPath, password = '') {
    try {
      const info = await api('/api/library/open', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: relPath, password }),
      });
      activeLibraryPath = relPath;
      loadDoc(info);
      renderLibraryList();
    } catch (err) {
      if (err.code === 'password_required' || err.code === 'wrong_password') {
        const pw = await showPrompt(err.code === 'wrong_password' ? 'Wrong password. Try again:' : 'This PDF is password-protected. Enter its password:', '', { title: 'Password required', type: 'password', placeholder: 'Enter PDF password', confirmText: 'Open' });
        if (pw !== null) return openLibraryFile(relPath, pw);
      } else toast(err.message);
    }
  }

  let libraryListEl = null;
  let libraryMetaEl = null;
  let favoriteListEl = null;

  async function refreshFavoriteFolders() {
    if (!favoriteListEl) return;
    try {
      const { favorites = [] } = await api('/api/library/favorites');
      favoriteListEl.replaceChildren();
      if (!favorites.length) {
        favoriteListEl.append(h('p', { class: 'hint', text: 'No favorite folders saved yet.' }));
        return;
      }
      for (const favorite of favorites) {
        const open = h('button', {
          class: 'favorite-folder-open', type: 'button', title: favorite.path,
          oncontextmenu: (e) => {
            e.preventDefault();
            showContextMenu(e.clientX, e.clientY, [
              { label: 'Open folder', run: () => revealInExplorer('folder', favorite.path) },
            ]);
          },
          onclick: async () => {
            try {
              const result = await api('/api/library/load', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path: favorite.path }),
              });
              libraryFiles = result.files || [];
              libraryFolder = result.folder_path || '';
              activeLibraryPath = '';
              renderLibraryList();
              toast(libraryFiles.length ? `${libraryFiles.length} PDF file(s) found.` : 'No PDF files found in this folder.');
            } catch (err) { toast(err.message); await refreshFavoriteFolders(); }
          },
        }, h('span', { class: 'favorite-folder-name', text: favorite.name }),
        h('span', { class: 'favorite-folder-path', text: favorite.path }));
        const remove = h('button', {
          class: 'favorite-folder-remove', type: 'button', title: 'Remove favorite',
          text: '×', onclick: async () => {
            try {
              await api('/api/library/favorites', {
                method: 'DELETE', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path: favorite.path }),
              });
              refreshFavoriteFolders();
            } catch (err) { toast(err.message); }
          },
        });
        favoriteListEl.append(h('div', { class: 'favorite-folder-row' }, open, remove));
      }
    } catch (err) { favoriteListEl.replaceChildren(h('p', { class: 'hint', text: err.message })); }
  }

  async function saveCurrentFolderFavorite() {
    if (!libraryFolder) { toast('Choose a folder first.'); return; }
    const suggested = libraryFolder.split(/[\\/]/).filter(Boolean).pop() || libraryFolder;
    const name = await showPrompt('Name this favorite folder:', suggested, { title: 'Save favorite folder', placeholder: 'Folder name', confirmText: 'Save' });
    if (name === null || !name.trim()) return;
    try {
      await api('/api/library/favorites', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: libraryFolder, name: name.trim() }),
      });
      refreshFavoriteFolders();
      toast('Favorite folder saved.');
    } catch (err) { toast(err.message); }
  }

  function renderLibraryList() {
    if (!libraryListEl) return;
    libraryMetaEl.textContent = libraryFolder
      ? `${libraryFiles.length} PDF file(s) · ${libraryFolder}` : 'Choose a folder to see its PDFs.';
    libraryListEl.replaceChildren();
    if (!libraryFiles.length) {
      libraryListEl.append(h('p', { class: 'hint', text: 'Choose a folder containing PDFs. Subfolders are included.' }));
      return;
    }
    for (const file of libraryFiles) {
      const label = file.folder ? `${file.folder}/${file.name}` : file.name;
      const item = h('button', {
        class: `library-item${activeLibraryPath === file.path ? ' active' : ''}`,
        type: 'button', title: label,
        oncontextmenu: (e) => {
          e.preventDefault();
          showContextMenu(e.clientX, e.clientY, [
            { label: 'Open containing folder', run: () => revealInExplorer('file', file.path) },
          ]);
        },
        onclick: () => openLibraryFile(file.path),
      }, h('span', { class: 'library-item-name', text: file.name }),
      h('span', { class: 'library-item-folder', text: file.folder || 'Root folder' }));
      libraryListEl.append(item);
    }
  }

  // ================================================================ 3) Tabs
  const tabs = new Map();

  /**
   * Adds a tab to the sidebar.
   *   id      unique identifier
   *   title   tab title
   *   init    (panel) => void        once, when built
   *   onShow  (panel) => void        every time the tab is shown or the document changes
   */
  function addTab({ id, title, init, onShow }) {
    const btn = h('button', { class: 'tab', type: 'button', role: 'tab', text: title, onclick: () => showTab(id) });
    const panel = h('section', { class: 'panel', role: 'tabpanel' });
    panel.hidden = true;
    els.tabs.append(btn);
    els.panels.append(panel);
    tabs.set(id, { btn, panel, onShow });
    init?.(panel);
    if (!state.tab) showTab(id);
  }

  /** Changes a tab's title (e.g. to show a count: "Notes (3)"). */
  function setTabTitle(id, title) {
    const t = tabs.get(id);
    if (t) t.btn.textContent = title;
  }

  function showTab(id) {
    state.tab = id;
    for (const [tid, t] of tabs) {
      t.btn.classList.toggle('active', tid === id);
      t.btn.setAttribute('aria-selected', String(tid === id));
      t.panel.hidden = tid !== id;
    }
    refreshActiveTab();
  }

  function refreshActiveTab() {
    const t = tabs.get(state.tab);
    t?.onShow?.(t.panel);
  }

  const noDocHint = () => h('p', { class: 'hint', text: 'Open a PDF first.' });

  function registerBuiltinTabs() {
    // ---- Folder library
    addTab({
      id: 'library', title: 'Library',
      init(panel) {
        const choose = h('button', { class: 'btn primary library-choose', type: 'button', text: 'Choose Folder', onclick: chooseLibraryFolder });
        const save = h('button', { class: 'btn library-choose', type: 'button', text: 'Save Current Folder', onclick: saveCurrentFolderFavorite });
        const favoritesTitle = h('h3', { class: 'library-section-title', text: 'Favorite folders' });
        favoriteListEl = h('div', { class: 'favorite-folder-list' });
        libraryMetaEl = h('p', { class: 'library-meta', text: 'Choose a folder to see its PDFs.', oncontextmenu: (e) => { if (!libraryFolder) return; e.preventDefault(); showContextMenu(e.clientX, e.clientY, [{ label: 'Open folder', run: () => revealInExplorer('folder', libraryFolder) }]); } });
        libraryListEl = h('div', { class: 'library-list' });
        panel.append(choose, save, favoritesTitle, favoriteListEl, libraryMetaEl, libraryListEl);
        renderLibraryList();
        refreshFavoriteFolders();
      },
      onShow() { renderLibraryList(); refreshFavoriteFolders(); },
    });

    // ---- Pages (thumbnails)
    addTab({
      id: 'thumbs', title: 'Pages',
      onShow(panel) {
        const doc = state.doc;
        if (!doc) { delete panel.dataset.doc; panel.replaceChildren(noDocHint()); return; }
        if (panel.dataset.doc !== doc.id) {
          panel.dataset.doc = doc.id;
          panel.replaceChildren(h('div', { class: 'thumbs' }, ...doc.pages.map(([w, hgt], i) => {
            const img = h('img', {
              loading: 'lazy', alt: '', width: '120', height: String(Math.round(120 * hgt / w)),
            });
            img.src = `/api/doc/${doc.id}/page/${i + 1}.png?scale=${(240 / w).toFixed(3)}`;
            return h('button', {
              class: 'thumb', type: 'button', 'data-page': i + 1, 'aria-label': `Page ${i + 1}`,
              onclick: () => goTo(i + 1),
            }, img, h('span', { text: String(i + 1) }));
          })));
        }
        markThumb(panel);
      },
    });
    Reader.on('page:change', () => {
      const t = tabs.get('thumbs');
      if (state.tab === 'thumbs') markThumb(t.panel);
    });
    function markThumb(panel) {
      $('.thumb.current', panel)?.classList.remove('current');
      const cur = $(`.thumb[data-page="${state.page}"]`, panel);
      cur?.classList.add('current');
      cur?.scrollIntoView({ block: 'nearest' });
    }

    // ---- Table of contents
    addTab({
      id: 'outline', title: 'Outline',
      onShow(panel) {
        const doc = state.doc;
        if (!doc) { delete panel.dataset.doc; panel.replaceChildren(noDocHint()); return; }
        if (panel.dataset.doc === doc.id) return;
        panel.dataset.doc = doc.id;
        if (!doc.toc.length) { panel.replaceChildren(h('p', { class: 'hint', text: 'This file has no outline.' })); return; }
        const minLvl = Math.min(...doc.toc.map((t) => t[0]));
        panel.replaceChildren(h('ul', { class: 'toc' }, ...doc.toc.map(([lvl, title, page]) =>
          h('li', {}, h('button', {
            type: 'button', title: `Page ${page}`, style: `--lvl:${lvl - minLvl}`,
            onclick: () => goTo(page), text: title || `Page ${page}`,
          })))));
      },
    });

    // ---- Search
    let searchInput, searchStatus, searchList;
    addTab({
      id: 'search', title: 'Search',
      init(panel) {
        searchInput = h('input', { type: 'search', id: 'search-input', placeholder: 'Search in text…', 'aria-label': 'Search' });
        searchStatus = h('p', { class: 'hint' });
        searchList = h('ul', { class: 'results' });
        panel.append(
          h('form', { class: 'search-form', onsubmit: (e) => { e.preventDefault(); runSearch(searchInput.value.trim()); } },
            searchInput, h('button', { class: 'btn', type: 'submit', text: 'Search' })),
          searchStatus, searchList);
      },
      onShow() {
        if (!state.doc) searchStatus.textContent = 'Open a PDF first.';
        else if (!state.query) { searchStatus.textContent = ''; searchList.replaceChildren(); }
      },
    });
    Reader.on('doc:open', () => { searchInput.value = ''; searchStatus.textContent = ''; searchList.replaceChildren(); });
    Reader.on('doc:close', () => { searchInput.value = ''; searchStatus.textContent = 'Open a PDF first.'; searchList.replaceChildren(); });

    async function runSearch(q) {
      if (!state.doc) return;
      state.query = q;
      state.hitPages = new Set();
      searchList.replaceChildren();
      refreshHighlights();
      if (!q) { searchStatus.textContent = ''; return; }
      searchStatus.textContent = 'Searching…';
      try {
        const { results } = await api(`/api/doc/${state.doc.id}/search?q=${encodeURIComponent(q)}`);
        if (q !== state.query) return;
        state.hitPages = new Set(results.map((r) => r.page));
        const total = results.reduce((s, r) => s + r.count, 0);
        searchStatus.textContent = results.length
          ? `${total} ${total === 1 ? 'match' : 'matches'} on ${results.length} ${results.length === 1 ? 'page' : 'pages'}`
          : 'No results found.';
        searchList.replaceChildren(...results.map((r) => h('li', {},
          h('button', { class: 'hit', type: 'button', onclick: () => goTo(r.page) },
            h('span', { class: 'hit-page', text: `Page ${r.page}` }),
            h('span', { class: 'hit-snippet', dir: 'auto', text: r.snippet })))));
        refreshHighlights();
      } catch (err) {
        searchStatus.textContent = err.message;
      }
    }
    Reader.focusSearch = () => { showTab('search'); searchInput.focus(); searchInput.select(); };

    // ---- Text of the current page
    let textHead, textBody;
    const loadText = async () => {
      if (!state.doc || state.tab !== 'text') return;
      const { id } = state.doc, n = state.page;
      try {
        const { text } = await api(`/api/doc/${id}/page/${n}/text`);
        if (state.doc?.id !== id || state.page !== n) return;
        textHead.firstChild.textContent = `Page ${n} text`;
        textBody.textContent = text.trim() || 'No text found on this page (it may be a scanned image).';
      } catch { /* document was closed */ }
    };
    addTab({
      id: 'text', title: 'Text',
      init(panel) {
        textHead = h('div', { class: 'text-head' }, h('strong', { text: '' }),
          h('button', {
            class: 'btn', type: 'button', text: 'Copy',
            onclick: () => navigator.clipboard.writeText(textBody.textContent).then(() => toast('Text copied.')),
          }));
        textBody = h('pre', { class: 'text-body', dir: 'auto' });
        panel.append(textHead, textBody);
      },
      onShow() {
        if (!state.doc) { textHead.firstChild.textContent = ''; textBody.replaceChildren(noDocHint()); return; }
        loadText();
      },
    });
    Reader.on('page:change', debounce(loadText, 200));
  }

  // ---- Settings: Reader.addSettingsSection({ id, title, build(el), onOpen(el) })
  const settingsEl = $('#settings');
  const settingsSections = new Map();
  function addSettingsSection({ id, title, build, onOpen }) {
    const body = h('div', { class: 'set-body' });
    const section = h('section', { class: 'set-section', 'data-id': id }, h('h3', { text: title }), body);
    $('#settings-body').append(section);
    build(body);
    settingsSections.set(id, { section, body, onOpen });
  }
  function openSettings(id) {
    for (const s of settingsSections.values()) s.onOpen?.(s.body);
    if (!settingsEl.open) settingsEl.showModal();
    if (id) settingsSections.get(id)?.section.scrollIntoView({ block: 'nearest' });
  }
  Reader.addSettingsSection = addSettingsSection;
  Reader.openSettings = openSettings;
  $('#btn-settings').addEventListener('click', () => openSettings());
  $('#settings-close').addEventListener('click', () => settingsEl.close());
  settingsEl.addEventListener('click', (e) => { if (e.target === settingsEl) settingsEl.close(); });   // click on the backdrop

  Reader.addSettingsSection({
    id: 'storage', title: 'Data storage',
    build(el) {
      const current = h('p', { class: 'set-status', role: 'status', text: 'Loading data location…' });
      const pathInput = h('input', { type: 'text', readonly: 'readonly', 'aria-label': 'Data folder location' });
      const browse = h('button', { class: 'btn', type: 'button', text: 'Choose new location' });
      const move = h('button', { class: 'btn primary', type: 'button', text: 'Move existing data here' });
      const backup = h('button', { class: 'btn', type: 'button', text: 'Back up data' });
      const reset = h('button', { class: 'btn ghost', type: 'button', text: 'Use portable Data folder' });
      const status = h('p', { class: 'set-status', role: 'status' });
      let chosen = '';
      const say = (msg, kind='') => { status.textContent = msg; status.dataset.kind = kind; };
      async function refresh() {
        try { const info = await api('/api/storage'); pathInput.value = info.data_dir; current.textContent = info.is_default ? 'Using the portable Data folder beside the application.' : 'Using a custom data folder.'; }
        catch (err) { current.textContent = err.message; current.dataset.kind = 'error'; }
      }
      browse.addEventListener('click', async () => {
        try { const r = await api('/api/storage/pick', { method: 'POST' }); if (r.cancelled) return; chosen = r.path; pathInput.value = chosen; say('Destination selected. Click “Move existing data here” to migrate your files.'); }
        catch (err) { say(err.message, 'error'); }
      });
      move.addEventListener('click', async () => {
        if (!chosen) { say('Choose a destination folder first.', 'error'); return; }
        if (!await showConfirm(`Copy all PDF Reader data to this folder?\n\n${chosen}\n\nThe original data will be kept. The app must restart after migration.`, { title: 'Move data folder', confirmText: 'Copy data' })) return;
        move.disabled = true;
        try { const r = await api('/api/storage/move', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: chosen }) }); say(`Data copied and verified. Restart PDF Reader to use: ${r.data_dir}`, 'ok'); await refresh(); }
        catch (err) { say(err.message, 'error'); } finally { move.disabled = false; }
      });
      reset.addEventListener('click', async () => {
        if (!await showConfirm('Switch back to the portable Data folder? Your custom data folder will not be deleted.', { title: 'Restore portable folder', confirmText: 'Switch back' })) return;
        try { const r = await api('/api/storage/reset', { method: 'POST' }); pathInput.value = r.data_dir; say('Portable Data folder selected. Restart PDF Reader to apply.', 'ok'); await refresh(); }
        catch (err) { say(err.message, 'error'); }
      });
      backup.addEventListener('click', async () => {
        backup.disabled = true;
        try { const r = await api('/api/storage/backup', { method: 'POST' }); if (!r.cancelled) say(`Backup created: ${r.backup_dir}`, 'ok'); }
        catch (err) { say(err.message, 'error'); } finally { backup.disabled = false; }
      });
      el.append(h('p', {}, 'Choose where notes, annotations, notebooks, Pomodoro history, Gemini keys, chat history, and folder favorites are stored. The default is the portable Data folder beside the application. You can use another internal or external drive.'), current, pathInput, h('div', { class: 'set-actions' }, browse, move, backup, reset), status);
      refresh();
    },
    onOpen(el) { el.refreshNow?.(); },
  });

  // ================================================================ 4) Toolbar and shortcuts
  $('#btn-open').addEventListener('click', () => els.file.click());
  $('#btn-open-empty').addEventListener('click', () => els.file.click());
  $('#btn-open-folder').addEventListener('click', chooseLibraryFolder);
  $('#btn-open-folder-empty').addEventListener('click', chooseLibraryFolder);
  $('#btn-close-doc').addEventListener('click', closeDoc);
  els.file.addEventListener('change', () => {
    const f = els.file.files[0];
    els.file.value = '';
    if (f) openFile(f);
  });

  $('#btn-sidebar').addEventListener('click', () => document.body.classList.toggle('sidebar-closed'));

  // Resizable sidebar; width is remembered locally between launches.
  const sidebar = $('#sidebar');
  const sidebarResizer = $('#sidebar-resizer');
  const savedSidebarWidth = Number(localStorage.getItem('pdfreader:sidebar-width'));
  if (savedSidebarWidth >= 180 && savedSidebarWidth <= 900) {
    document.documentElement.style.setProperty('--side-w', `${savedSidebarWidth}px`);
  }
  if (sidebarResizer && sidebar) {
    sidebarResizer.addEventListener('pointerdown', (e) => {
      if (innerWidth <= 720 || document.body.classList.contains('sidebar-closed')) return;
      e.preventDefault();
      sidebarResizer.setPointerCapture(e.pointerId);
      const startX = e.clientX;
      const startWidth = sidebar.getBoundingClientRect().width;
      const rtl = getComputedStyle(document.documentElement).direction === 'rtl';
      document.body.classList.add('resizing-sidebar');
      const move = (ev) => {
        const delta = (ev.clientX - startX) * (rtl ? -1 : 1);
        const width = clamp(startWidth + delta, 200, Math.min(700, innerWidth * 0.6));
        document.documentElement.style.setProperty('--side-w', `${width}px`);
      };
      const up = () => {
        sidebarResizer.removeEventListener('pointermove', move);
        sidebarResizer.removeEventListener('pointerup', up);
        sidebarResizer.removeEventListener('pointercancel', up);
        document.body.classList.remove('resizing-sidebar');
        localStorage.setItem('pdfreader:sidebar-width', String(Math.round(sidebar.getBoundingClientRect().width)));
      };
      sidebarResizer.addEventListener('pointermove', move);
      sidebarResizer.addEventListener('pointerup', up);
      sidebarResizer.addEventListener('pointercancel', up);
    });
    sidebarResizer.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      const rtl = getComputedStyle(document.documentElement).direction === 'rtl';
      const sign = (e.key === 'ArrowRight' ? 1 : -1) * (rtl ? -1 : 1);
      const width = clamp(sidebar.getBoundingClientRect().width + sign * 16, 200, Math.min(700, innerWidth * 0.6));
      document.documentElement.style.setProperty('--side-w', `${width}px`);
      localStorage.setItem('pdfreader:sidebar-width', String(Math.round(width)));
    });
  }
  $('#btn-prev').addEventListener('click', () => goTo(state.page - 1));
  $('#btn-next').addEventListener('click', () => goTo(state.page + 1));
  els.pageInput.addEventListener('change', () => goTo(els.pageInput.value));
  $('#btn-zoom-in').addEventListener('click', () => stepZoom(1));
  $('#btn-zoom-out').addEventListener('click', () => stepZoom(-1));
  els.zoomSelect.addEventListener('change', () => {
    const v = els.zoomSelect.value;
    if (v === 'width' || v === 'page') setZoom(v);
    else setZoom('custom', +v);
  });

  const THEMES = ['light', 'cream', 'dark'];
  const THEME_LABELS = { light: 'Light', cream: 'Creamy', dark: 'Night' };

  function applyTheme(theme) {
    const valid = THEMES.includes(theme) ? theme : 'light';
    document.documentElement.dataset.theme = valid;
    const next = THEMES[(THEMES.indexOf(valid) + 1) % THEMES.length];
    const btn = $('#btn-theme');
    if (btn) {
      btn.title = `Theme: ${THEME_LABELS[valid]} (click for ${THEME_LABELS[next]})`;
      btn.setAttribute('aria-label', btn.title);
    }
    try { localStorage.setItem('pdfreader:theme', valid); } catch { /* ignore */ }
  }
  $('#btn-theme').addEventListener('click', () => {
    const cur = document.documentElement.dataset.theme || 'light';
    applyTheme(THEMES[(THEMES.indexOf(cur) + 1) % THEMES.length]);
  });

  // ---- Workspace embed bridge (?embed=1)
  // The React shell mounts this reader in an iframe: it hides its own chrome
  // (the shell owns navigation) and talks to the host over postMessage.
  const EMBED = new URLSearchParams(location.search).get('embed') === '1';

  function postToHost(message) {
    if (!EMBED || window.parent === window) return;
    try { window.parent.postMessage({ source: 'om-reader', ...message }, location.origin); } catch { /* host gone */ }
  }

  function docState() {
    return {
      type: 'doc',
      name: state.doc?.filename || '',
      title: state.doc?.title || '',
      page: state.page,
      pages: state.doc?.page_count || 0,
      path: state.doc?.source_path || state.doc?.library_path || '',
    };
  }

  async function openFromHost(path, page = 1) {
    try {
      const info = await api('/api/reader/open-path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path }),
      });
      loadDoc(info);
      const wanted = clamp(Math.round(+page) || 1, 1, info.page_count || 1);
      if (wanted > 1) goTo(wanted);
      postToHost(docState());
      els.viewer.focus({ preventScroll: true });
    } catch (err) {
      toast(err.message);
      postToHost({ type: 'error', message: err.message });
    }
  }

  if (EMBED) {
    document.body.classList.add('embed');
    document.documentElement.dataset.embed = '1';
    Reader.on('doc:open', () => postToHost(docState()));
    Reader.on('doc:close', () => postToHost({ type: 'doc', name: '', page: 1, pages: 0 }));
    Reader.on('page:change', () => postToHost(docState()));

    window.addEventListener('message', (event) => {
      if (event.origin !== location.origin && event.origin !== 'null') return;
      const data = event.data;
      if (!data || data.source !== 'om-workspace') return;
      if (data.type === 'om:open' && data.path) openFromHost(String(data.path), data.page);
      else if (data.type === 'om:theme' && THEMES.includes(data.theme)) applyTheme(data.theme);
    });
  }

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && state.doc) {
      e.preventDefault();
      document.body.classList.remove('sidebar-closed');
      Reader.focusSearch();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.matches('input, textarea, select')) return;
    if (!state.doc || document.body.classList.contains('focus-open') || document.body.classList.contains('notebook-open') || document.body.classList.contains('pomo-open') || document.querySelector('dialog[open]')) return;
    switch (e.key) {
      case 'n': goTo(state.page + 1); break;
      case 'p': goTo(state.page - 1); break;
      case '+': case '=': stepZoom(1); break;
      case '-': stepZoom(-1); break;
      default: return;
    }
    e.preventDefault();
  });

  // ---- Right-click menu on selected text
  // Plugins add new entries with Reader.addContextAction({ id, label, run({ text, page }) }).
  const contextActions = [];
  let menuEl = null;

  function addContextAction(action) { contextActions.push(action); }

  function closeMenu() { menuEl?.remove(); menuEl = null; }

  /** Selected text on the pages and its page number; null if nothing is selected. */
  function selectionInfo() {
    const sel = getSelection();
    if (!sel || !sel.rangeCount) return null;
    const text = sel.toString().replace(/\n{3,}/g, '\n\n').trim();
    if (!text) return null;
    const node = sel.anchorNode;
    const host = node?.nodeType === 1 ? node : node?.parentElement;
    const extra = host?.closest('[data-ctx-page]');           // focus view: it reports its own page
    if (extra) return { text, page: +extra.dataset.ctxPage };
    const pageEl = host?.closest('.page');
    if (!pageEl || !els.viewer.contains(pageEl)) return null;
    return { text, page: +pageEl.dataset.index + 1 };
  }

  function showContextMenu(x, y, items) {
    closeMenu();
    if (!items.length) return;
    menuEl = h('div', { class: 'ctx-menu', role: 'menu' }, ...items.map((item) =>
      h('button', {
        type: 'button', role: 'menuitem', text: item.label,
        onclick: () => { closeMenu(); item.run(); },
      })));
    document.body.append(menuEl);
    const { width, height } = menuEl.getBoundingClientRect();
    menuEl.style.left = `${Math.max(8, Math.min(x, innerWidth - width - 8))}px`;
    menuEl.style.top = `${Math.max(8, Math.min(y, innerHeight - height - 8))}px`;
    menuEl.firstChild?.focus();
  }

  async function revealInExplorer(kind, path) {
    try {
      await api('/api/library/reveal', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, path }),
      });
    } catch (err) { toast(err.message); }
  }

  function onContextMenu(e) {
    const sel = selectionInfo();
    const pageEl = e.target.closest?.('.page');
    let anchor = null;
    let page = sel?.page ?? null;
    if (pageEl && els.viewer.contains(pageEl) && state.doc) {
      page = +pageEl.dataset.index + 1;
      const r = pageEl.getBoundingClientRect();
      anchor = [
        +clamp((e.clientX - r.left) / Math.max(1, r.width), 0, 1).toFixed(5),
        +clamp((e.clientY - r.top) / Math.max(1, r.height), 0, 1).toFixed(5),
      ];
    }
    if (!sel && !anchor) return;
    const info = { text: sel?.text || '', page, anchor, hasSelection: Boolean(sel) };
    const items = contextActions
      .filter((a) => !a.when || a.when(info))
      .map((a) => ({ label: a.label, run: () => a.run(info) }));
    if (!items.length) return;
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, items);
  }
  els.viewer.addEventListener('contextmenu', onContextMenu);
  /** Plugins can also enable the selected-text right-click menu on their own area. */
  Reader.attachContextMenu = (el) => el.addEventListener('contextmenu', onContextMenu);
  document.addEventListener('pointerdown', (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
  els.viewer.addEventListener('scroll', closeMenu, { passive: true });
  els.panels.addEventListener('scroll', closeMenu, { passive: true, capture: true });
  window.addEventListener('blur', closeMenu);

  addContextAction({
    id: 'copy',
    label: 'Copy',
    when: (info) => Boolean(info?.hasSelection),
    run: ({ text }) => navigator.clipboard.writeText(text)
      .then(() => toast('Copied.'))
      .catch(() => toast('Could not copy.')),
  });

  // drag & drop
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer?.types?.includes('Files');
  window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { dragDepth++; document.body.classList.add('dragging'); } });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) document.body.classList.remove('dragging');
  });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragging');
    const f = [...(e.dataTransfer?.files || [])].find((x) => x.type === 'application/pdf' || /\.pdf$/i.test(x.name));
    if (f) openFile(f); else toast('Only PDF files are supported.');
  });

  // ================================================================ 5) Startup
  async function loadPlugins() {
    try {
      const { scripts } = await api('/api/plugins');
      for (const src of scripts) {
        await new Promise((resolve) => {
          const s = document.createElement('script');
          s.src = src;
          s.onload = resolve;
          s.onerror = () => { console.error('Plugin failed to load:', src); resolve(); };
          document.head.append(s);
        });
      }
    } catch (e) { console.error(e); }
  }

  (async function init() {
    let theme = null;
    try { theme = localStorage.getItem('pdfreader:theme'); } catch { /* ignore */ }
    applyTheme(theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
    if (innerWidth < 720) document.body.classList.add('sidebar-closed');

    registerBuiltinTabs();
    await loadPlugins();                         // plugins are ready before the first document

    try {
      const { doc } = await api('/api/initial');
      if (doc) loadDoc(doc);
    } catch (e) { console.error(e); }

    if (EMBED) {
      postToHost({ type: 'ready' });
      if (state.doc) postToHost(docState());
    }
  })();
})();
