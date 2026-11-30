/* Crop and focus plugin: view and read just one region of a page, not the whole page.
 *
 *  - Crop button (or the C key) → drag a rectangle on the page → only that region is shown, large and alone.
 *  - A floating tool dock at the top: select text, highlighter, underline, pen, eraser (all icons; shortcuts: V H U D E).
 *  - Highlighter and underline can "snap" to a text line (magnet): position and length land exactly on that line.
 *  - At the bottom is the note panel with tabs. Plugins (like Gemini) add new tabs with Reader.focus.addPane.
 *  - Crops that have anything written, drawn or chatted in them are saved automatically (data/crops/, one file per PDF).
 *  - Python half: plugins/crops.py
 *
 * For plugins (Reader.focus):
 *   crop, docId            current crop and document (null if the focus view is closed)
 *   addPane({ id, title, iconName, init(pane), onShow(crop) })
 *   showPane(id), touch(), appendNote(text)
 * Events: Reader.on('focus:open', crop) and Reader.on('focus:close')
 */
(() => {
  const { h, api, state, icon } = Reader;
  const $ = (sel, root = document) => root.querySelector(sel);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const PT = 96 / 72;                                   // point → CSS pixels at 100% zoom
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

  // Background color of the region (paper). "Night" inverts the image.
  const TINTS = [
    ['white', 'White', '#ffffff'], ['cream', 'Cream', '#f5ebd0'], ['green', 'Soft green', '#dcefdc'],
    ['blue', 'Soft blue', '#dbe8f6'], ['gray', 'Gray', '#e4e4e4'], ['night', 'Night', '#2b2722'],
  ];
  const TINT_HEX = Object.fromEntries(TINTS.map(([k, , hex]) => [k, hex]));
  const LABELS = [['yellow', 'Yellow'], ['pink', 'Pink'], ['green', 'Green'], ['blue', 'Blue']];
  const DEFAULT_HL_COLORS = ['#ffe45c', '#7ee8a0', '#ff9ec7', '#86c8ff', '#ffb066'];
  const DEFAULT_INK_COLORS = ['#d32f2f', '#1565c0', '#2e7d32', '#111111', '#f57c00'];
  const COLOR_NAMES = ['Color 1', 'Color 2', 'Color 3', 'Color 4', 'Color 5'];
  const COLOR_PREF_KEY = 'pdfreader:annotation-colors';
  let HL_COLORS = DEFAULT_HL_COLORS.map((c, i) => [c, COLOR_NAMES[i]]);
  let INK_COLORS = DEFAULT_INK_COLORS.map((c, i) => [c, COLOR_NAMES[i]]);
  function loadAnnotationColors() {
    try {
      const saved = JSON.parse(localStorage.getItem(COLOR_PREF_KEY) || '{}');
      const valid = (arr, defaults) => defaults.map((fallback, i) => {
        const value = arr?.[i];
        return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
      });
      HL_COLORS = valid(saved.highlight, DEFAULT_HL_COLORS).map((c, i) => [c, COLOR_NAMES[i]]);
      INK_COLORS = valid(saved.ink, DEFAULT_INK_COLORS).map((c, i) => [c, COLOR_NAMES[i]]);
    } catch { /* use defaults */ }
    hlColor = HL_COLORS[0][0];
    inkColor = INK_COLORS[0][0];
  }
  function saveAnnotationColors() {
    try { localStorage.setItem(COLOR_PREF_KEY, JSON.stringify({
      highlight: HL_COLORS.map(([c]) => c), ink: INK_COLORS.map(([c]) => c),
    })); } catch { Reader.toast('Could not save annotation colors.'); }
    renderOpts();
    Reader.emit('annotation-colors:change');
  }
  // stroke widths in points (thin, medium, thick). The highlighter used to be 13; the default is now 10.
  const SIZES = { hl: [7, 10, 13], pen: [1, 1.6, 2.6], ul: [1.2, 1.8, 2.8] };
  const SIZE_NAMES = ['Thin', 'Medium', 'Thick'];
  const TOOLS = [
    ['select', 'cursor', 'Select text', 'V'], ['hl', 'highlighter', 'Highlighter', 'H'], ['ul', 'underline', 'Underline', 'U'],
    ['pen', 'pencil', 'Draw', 'D'], ['eraser', 'eraser', 'Eraser', 'E'],
  ];
  const KEYS = { v: 'select', h: 'hl', u: 'ul', d: 'pen', e: 'eraser' };
  const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

  const newId = () => crypto.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;

  // ------------------------------------------------------------ State
  let docHash = null;
  let crops = [];                  // saved crops of the current document
  let saveTimer = null;
  let cropping = false;            // rectangle selection mode on the page

  // Focus view
  let crop = null;                 // crop being shown (draft or saved)
  let tool = 'select', hlColor = HL_COLORS[0][0], inkColor = INK_COLORS[0][0];
  loadAnnotationColors();
  let sizeIdx = { hl: 1, pen: 1, ul: 1 };
  let snap = lsGet('pdfreader:snap') !== '0';
  let zoomMul = 1, undo = [], k = 1, W = 0, H = 0, imgScale = 0, textToken = 0;
  let fvLines = null, fvDocId = null, linesReq = null, activePane = 'note';
  const ui = {};
  const panes = new Map();

  Reader.addSettingsSection({
    id: 'annotation-colors', title: 'Annotation colors',
    build(body) {
      const help = h('p', { class: 'hint', text: 'Choose the five colors used by the highlighter and by underline / pen. Changes are saved on this computer.' });
      const makeGroup = (title, key, colors) => {
        const group = h('div', { class: 'color-settings-group' }, h('h4', { text: title }));
        colors.forEach(([value], i) => {
          const input = h('input', { type: 'color', value, 'aria-label': `${title} color ${i + 1}` });
          input.addEventListener('input', () => {
            const previous = colors[i][0];
            colors[i][0] = input.value;
            if (key === 'highlight' && hlColor === previous) hlColor = input.value;
            if (key === 'ink' && inkColor === previous) inkColor = input.value;
            group.querySelectorAll('code')[i].textContent = input.value.toUpperCase();
            saveAnnotationColors();
          });
          group.append(h('label', { class: 'color-setting' }, h('span', { text: `Color ${i + 1}` }), input, h('code', { text: value.toUpperCase() })));
          input.addEventListener('change', () => {
            group.querySelectorAll('code')[i].textContent = input.value.toUpperCase();
          });
        });
        return group;
      };
      body.append(help, makeGroup('Highlighter', 'highlight', HL_COLORS), makeGroup('Underline and pen', 'ink', INK_COLORS));
    },
    onOpen(body) {
      body.querySelectorAll('input[type="color"]').forEach((input) => {
        const group = input.closest('.color-settings-group');
        const index = [...group.querySelectorAll('input[type="color"]')].indexOf(input);
        const list = group.querySelector('h4')?.textContent === 'Highlighter' ? HL_COLORS : INK_COLORS;
        input.value = list[index][0];
        input.parentElement.querySelector('code').textContent = list[index][0].toUpperCase();
      });
    },
  });

  // ------------------------------------------------------------ Storage
  function saveNow(hash = docHash, list = crops, keepalive = false) {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!hash) return;
    fetch(`/api/crops/${hash}`, {
      method: 'PUT', keepalive, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ crops: list }),
    }).then((r) => { if (!r.ok) throw new Error(r.statusText); })
      .catch(() => Reader.toast('Could not save crops.'));
  }

  function saveSoon() {
    clearTimeout(saveTimer);
    const hash = docHash, list = crops;
    saveTimer = setTimeout(() => saveNow(hash, list), 600);
  }
  window.addEventListener('pagehide', () => { if (saveTimer) saveNow(docHash, crops, true); });

  let listTimer = null;
  const renderListSoon = () => { clearTimeout(listTimer); listTimer = setTimeout(renderList, 350); };

  /** Every change to the current crop. A new crop enters the saved list with its first change. */
  function touch() {
    if (!crop) return;
    crop.updated = Date.now();
    if (!crops.includes(crop)) crops.push(crop);
    renderMarks();
    renderListSoon();
    saveSoon();
    setStatus();
  }

  const hasContent = (c) => Boolean(
    c.note.trim() || c.strokes.length || c.chat?.length || (c.title || '').trim() || (c.emoji || '').trim()
  );

  // ------------------------------------------------------------ Crop frames on the pages
  function renderMarks() {
    const pageEls = document.querySelectorAll('#pages .page');
    pageEls.forEach((el) => $(':scope > .crop-marks', el)?.remove());
    if (!state.doc) return;
    pageEls.forEach((el, i) => {
      const list = crops.filter((c) => c.page === i + 1);
      if (!list.length) return;
      const [pw, ph] = state.doc.pages[i];
      el.append(h('div', { class: 'crop-marks' }, ...list.map((c) => {
        const [x0, y0, x1, y1] = c.rect;
        const emoji = (c.emoji || '').trim();
        const title = (c.title || '').trim();
        const tabKids = [];
        if (emoji) tabKids.push(h('span', { class: 'crop-tab-emoji', text: emoji }));
        if (title) tabKids.push(h('span', { class: 'crop-tab-title', dir: 'auto', text: title }));
        tabKids.push(icon(hasContent(c) ? 'pencil' : 'crop'));
        const tip = [emoji, title].filter(Boolean).join(' ') || 'Open this crop';
        const tab = h('button', {
          class: 'crop-tab', type: 'button', title: tip, 'aria-label': `Open crop: ${tip}`,
          onclick: (e) => { e.stopPropagation(); openFocus(c); },
        }, ...tabKids);
        return h('div', {
          class: 'crop-mark', 'data-color': c.color,
          style: `left:${x0 / pw * 100}%;top:${y0 / ph * 100}%;width:${(x1 - x0) / pw * 100}%;height:${(y1 - y0) / ph * 100}%`,
        }, tab);
      })));
    });
  }

  // A plain click inside a crop's frame (without selecting text) opens it
  $('#pages').addEventListener('click', (e) => {
    if (cropping || crop || !state.doc || !getSelection().isCollapsed) return;
    if (Reader.annotations && Reader.annotations.tool !== 'select') return;
    if (e.target.closest?.('.doc-note-pin')) return;
    const pageEl = e.target.closest?.('.page');
    if (!pageEl) return;
    const i = +pageEl.dataset.index, r = pageEl.getBoundingClientRect(), [pw, ph] = state.doc.pages[i];
    const x = (e.clientX - r.left) / r.width * pw, y = (e.clientY - r.top) / r.height * ph;
    const area = (c) => (c.rect[2] - c.rect[0]) * (c.rect[3] - c.rect[1]);
    const hit = crops.filter((c) => c.page === i + 1 && x >= c.rect[0] && x <= c.rect[2] && y >= c.rect[1] && y <= c.rect[3])
      .sort((a, b) => area(a) - area(b))[0];
    if (hit) openFocus(hit);
  });

  // ------------------------------------------------------------ Rectangle selection on the page
  function setCropping(on) {
    if (on && (!state.doc || crop)) return;
    if (on) Reader.annotations?.setTool('select');
    cropping = on;
    document.body.classList.toggle('cropping', on);
    ui.cropBtn?.classList.toggle('active', on);
    if (on) Reader.toast('Drag a rectangle on the page (Esc to cancel)');
  }

  $('#pages').addEventListener('pointerdown', (e) => {
    if (!cropping || e.button !== 0) return;
    const pageEl = e.target.closest?.('.page');
    if (!pageEl) return;
    e.preventDefault();
    getSelection().removeAllRanges();
    const r = pageEl.getBoundingClientRect();
    const sx = clamp(e.clientX - r.left, 0, r.width), sy = clamp(e.clientY - r.top, 0, r.height);
    const box = h('div', { class: 'crop-rubber' });
    let cur = { l: sx, t: sy, w: 0, h: 0 };
    pageEl.append(box);
    pageEl.setPointerCapture(e.pointerId);

    const move = (ev) => {
      const x = clamp(ev.clientX - r.left, 0, r.width), y = clamp(ev.clientY - r.top, 0, r.height);
      cur = { l: Math.min(sx, x), t: Math.min(sy, y), w: Math.abs(x - sx), h: Math.abs(y - sy) };
      box.style.cssText = `left:${cur.l}px;top:${cur.t}px;width:${cur.w}px;height:${cur.h}px`;
    };
    const done = (ev) => {
      pageEl.removeEventListener('pointermove', move);
      pageEl.removeEventListener('pointerup', done);
      pageEl.removeEventListener('pointercancel', done);
      box.remove();
      if (ev.type === 'pointercancel' || cur.w < 14 || cur.h < 14) return;       // too small: accidental click
      const i = +pageEl.dataset.index, [pw, ph] = state.doc.pages[i];
      const fx = pw / r.width, fy = ph / r.height;
      setCropping(false);
      openFocus({
        id: newId(), page: i + 1, rect: [cur.l * fx, cur.t * fy, (cur.l + cur.w) * fx, (cur.t + cur.h) * fy].map((v) => +v.toFixed(2)),
        title: '', emoji: '', note: '', tint: 'white', color: 'yellow', strokes: [], chat: [], created: Date.now(), updated: Date.now(),
      });
    };
    pageEl.addEventListener('pointermove', move);
    pageEl.addEventListener('pointerup', done);
    pageEl.addEventListener('pointercancel', done);
  });

  // ------------------------------------------------------------ Building the focus view UI
  function fvBtn(iconName, title, onclick) {
    const b = h('button', { class: 'fv-btn', type: 'button', title, 'aria-label': title.replace(/\s*\(.*\)$/, ''), onclick });
    b.append(icon(iconName));
    return b;
  }
  const sep = () => h('span', { class: 'fv-sep', role: 'separator' });

  function buildFocus() {
    // ---- tool dock
    ui.toolBtns = TOOLS.map(([id, ic, label, key]) => {
      const b = fvBtn(ic, `${label} (${key})`, () => setTool(id));
      b.dataset.tool = id;
      return b;
    });
    ui.palette = h('div', { class: 'fv-palette' });
    ui.sizes = h('div', { class: 'fv-sizes', role: 'group', 'aria-label': 'Stroke size' },
      ...SIZE_NAMES.map((name, i) => h('button', {
        class: 'fv-size', type: 'button', title: name, 'aria-label': name, style: `--d:${[5, 8, 11][i]}px`,
        onclick: () => { sizeIdx[tool] = i; renderOpts(); },
      }, h('i'))));
    ui.snapBtn = fvBtn('magnet', 'Snap to text lines', toggleSnap);
    ui.opts = h('div', { class: 'fv-opts' }, ui.palette, ui.sizes, ui.snapBtn);

    ui.undoBtn = fvBtn('undo', 'Undo (Ctrl+Z)', doUndo);
    ui.clearBtn = fvBtn('clear', 'Clear all drawings', async () => {
      if (!crop?.strokes.length || !await Reader.confirm('Delete all highlights and drawings in this crop?', { title: 'Clear drawings', confirmText: 'Delete all', danger: true })) return;
      pushUndo();
      crop.strokes = [];
      drawStrokes();
      touch();
    });
    ui.zoomLabel = h('span', { class: 'fv-zoom' });
    ui.tint = h('select', { class: 'fv-tint', 'aria-label': 'Paper color', title: 'Paper color' },
      ...TINTS.map(([id, label]) => h('option', { value: id, text: `Paper: ${label}` })));
    ui.tint.addEventListener('change', () => { crop.tint = ui.tint.value; applyTint(); touch(); });

    const back = h('button', { class: 'fv-btn fv-back', type: 'button', title: 'Back to the page (Esc)', onclick: closeFocus }, icon('back'), h('span', { text: 'Back' }));
    ui.bar = h('div', { class: 'fv-bar', role: 'toolbar', 'aria-label': 'Annotation tools' },
      back,
      fvBtn('crop', 'New crop — close this one and select another region', () => { closeFocus(); setCropping(true); }),
      sep(), ...ui.toolBtns, sep(), ui.opts, sep(),
      ui.undoBtn, ui.clearBtn, sep(),
      fvBtn('minus', 'Zoom out', () => stepZoom(-1)), ui.zoomLabel, fvBtn('plus', 'Zoom in', () => stepZoom(1)),
      ui.tint);

    // ---- page
    ui.img = h('img', { alt: '', draggable: 'false' });
    ui.cHl = h('canvas', { class: 'fv-hl' });
    ui.cInk = h('canvas', { class: 'fv-ink' });
    ui.text = h('div', { class: 'text-layer fv-text' });
    ui.capture = h('div', { class: 'fv-capture' });
    ui.stage = h('div', { class: 'fv-stage tintable' }, ui.img, ui.cHl, ui.cInk, ui.text, ui.capture);
    ui.scroll = h('div', { class: 'fv-scroll' }, ui.stage);

    // ---- bottom panel: note + plugin tabs
    ui.status = h('span', { class: 'fv-status' });
    ui.tabs = h('div', { class: 'fv-tabs', role: 'tablist' });
    ui.panes = h('div', { class: 'fv-panes' });
    ui.labelDots = LABELS.map(([c, label]) => h('button', {
      class: 'note-dot', type: 'button', 'data-c': c, title: `${label} label`, 'aria-label': `${label} label`,
      onclick: () => { crop.color = c; markLabel(); touch(); },
    }));
    const nbBtn = h('button', {
      class: 'btn ghost', type: 'button', title: "Send this section's text and your note to the notebook", onclick: sendToNotebook,
    }, icon('notebook'), h('span', { text: 'Add to notebook' }));
    const saveBtn = fvBtn('check', 'Save this crop', () => { touch(); Reader.toast('Crop saved.'); });
    const delBtn = fvBtn('trash', 'Delete this crop', deleteCrop);
    ui.resizer = h('div', { class: 'fv-resizer', role: 'separator', 'aria-orientation': 'vertical', title: 'Drag to resize side panel' });
    ui.emojiInput = h('input', {
      class: 'crop-emoji-input', type: 'text', maxlength: '16',
      placeholder: '☺', title: 'Type or paste any emoji (or press Win + .)', 'aria-label': 'Marker emoji',
    });
    ui.emojiInput.addEventListener('input', () => {
      if (!crop) return;
      crop.emoji = ui.emojiInput.value.trim();
      if (crop.emoji) window.EmojiPicker?.recordRecent(crop.emoji);
      touch();
    });
    ui.emojiBtn = h('button', {
      class: 'btn ghost crop-emoji-btn', type: 'button',
      title: 'Open emoji picker (browse, search, or pick any emoji)', 'aria-label': 'Open emoji picker',
      text: '😀▾',
      onclick: (e) => {
        e.stopPropagation();
        if (!crop) return;
        window.EmojiPicker?.open(ui.emojiBtn, {
          value: crop.emoji,
          allowClear: true,
          onSelect: (em) => {
            if (!crop) return;
            crop.emoji = em;
            syncCropMetaUI();
            touch();
          },
        });
      },
    });
    ui.titleInput = h('input', {
      class: 'crop-title-input', type: 'text', dir: 'auto', maxlength: '120',
      placeholder: 'Crop title (shown beside page marker)…', 'aria-label': 'Crop title',
    });
    ui.titleInput.addEventListener('input', () => { if (!crop) return; crop.title = ui.titleInput.value; touch(); });
    const metaRow = h('div', { class: 'fv-meta-row' },
      h('div', { class: 'emoji-combo' }, ui.emojiInput, ui.emojiBtn),
      ui.titleInput);

    ui.notes = h('div', { class: 'fv-notes' }, ui.resizer,
      h('div', { class: 'fv-notes-head' }, ui.tabs, h('span', { class: 'spacer' }), ui.status, ...ui.labelDots, nbBtn, saveBtn, delBtn),
      metaRow,
      ui.panes);
    const savedH = +lsGet('pdfreader:notes-h');
    if (savedH >= 150) ui.notes.style.setProperty('--notes-h', `${savedH}px`);

    ui.root = h('div', { class: 'focus', id: 'focus', hidden: '' }, ui.bar, ui.scroll, ui.notes);
    const savedPanelW = Number(lsGet('pdfreader:notes-w'));
    if (savedPanelW >= 280) ui.root.style.setProperty('--notes-w', `${savedPanelW}px`);
    $('.main').append(ui.root);

    addPane({
      id: 'note', title: 'Note', iconName: 'note',
      init(pane) {
        ui.note = h('textarea', { class: 'fv-note', dir: 'auto', placeholder: 'Write a note about this section…', 'aria-label': 'Note' });
        ui.note.addEventListener('input', () => { crop.note = ui.note.value; touch(); });
        pane.append(ui.note);
      },
    });
    showPane('note');

    bindResizer();
    Reader.attachContextMenu?.(ui.stage);
    new ResizeObserver(syncOverlay).observe($('#viewer'));
    new ResizeObserver(debounce(layout, 100)).observe(ui.scroll);
    window.addEventListener('resize', syncOverlay);
    bindDrawing();
  }

  // ---- bottom panel tabs
  function addPane({ id, title, iconName, init, onShow }) {
    const tab = h('button', { class: 'fv-tab', type: 'button', role: 'tab', 'data-pane': id, onclick: () => showPane(id) });
    if (iconName) tab.append(icon(iconName));
    tab.append(h('span', { text: title }));
    const pane = h('div', { class: 'fv-pane', role: 'tabpanel', 'data-pane': id });
    pane.hidden = true;
    ui.tabs.append(tab);
    ui.panes.append(pane);
    panes.set(id, { tab, pane, onShow });
    init?.(pane);
    return pane;
  }

  function showPane(id) {
    if (!panes.has(id)) return;
    activePane = id;
    for (const [pid, p] of panes) {
      p.tab.setAttribute('aria-selected', String(pid === id));
      p.pane.hidden = pid !== id;
    }
    panes.get(id).onShow?.(crop);
  }

  function bindResizer() {
    ui.resizer.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      ui.resizer.setPointerCapture(e.pointerId);
      document.body.classList.add('resizing-notes');
      const startX = e.clientX, startW = ui.notes.getBoundingClientRect().width;
      const move = (ev) => {
        const maxW = Math.max(300, ui.root.clientWidth * 0.58);
        const nextW = clamp(startW + startX - ev.clientX, 280, maxW);
        ui.root.style.setProperty('--notes-w', `${nextW}px`);
      };
      const up = () => {
        ui.resizer.removeEventListener('pointermove', move);
        ui.resizer.removeEventListener('pointerup', up);
        ui.resizer.removeEventListener('pointercancel', up);
        document.body.classList.remove('resizing-notes');
        lsSet('pdfreader:notes-w', String(Math.round(ui.notes.getBoundingClientRect().width)));
      };
      ui.resizer.addEventListener('pointermove', move);
      ui.resizer.addEventListener('pointerup', up);
      ui.resizer.addEventListener('pointercancel', up);
    });
  }

  /** The focus view sits exactly over the reading area (the sidebar stays open and available). */
  function syncOverlay() {
    const v = $('#viewer').getBoundingClientRect(), m = $('.main').getBoundingClientRect();
    ui.root.style.left = `${v.left - m.left}px`;
    ui.root.style.top = `${v.top - m.top}px`;
    ui.root.style.width = `${v.width}px`;
    ui.root.style.height = `${v.height}px`;
  }

  // ------------------------------------------------------------ Opening and closing
  function openFocus(c) {
    if (!state.doc) return;
    if (Reader.notebook?.isBoardOpen?.()) Reader.notebook.closeBoard();
    if (Reader.pomodoro?.isDashboardOpen?.()) Reader.pomodoro.closeDashboard();
    if (crop) closeFocus();
    setCropping(false);
    c.chat ||= [];
    Reader.goTo(c.page);                                // after leaving, you stay where you were
    crop = c;
    fvDocId = state.doc.id;
    fvLines = null;
    linesReq = null;
    undo = [];
    zoomMul = 1;
    imgScale = 0;
    document.body.classList.add('focus-open');
    ui.root.hidden = false;
    syncOverlay();
    c.title ||= '';
    c.emoji ||= '';
    ui.note.value = c.note;
    ui.titleInput.value = c.title;
    window.EmojiPicker?.close();
    syncCropMetaUI();
    ui.tint.value = c.tint;
    ui.stage.dataset.ctxPage = String(c.page);
    ui.scroll.scrollTop = 0;
    applyTint();
    markLabel();
    setTool('select');
    setStatus();
    layout();
    Reader.emit('focus:open', c);
    showPane(activePane);
    ui.scroll.focus({ preventScroll: true });
  }

  function closeFocus() {
    window.EmojiPicker?.close();
    if (!crop) return;
    if (saveTimer) saveNow();
    Reader.emit('focus:close');
    crop = null;
    textToken++;
    ui.root.hidden = true;
    ui.img.removeAttribute('src');
    ui.text.replaceChildren();
    document.body.classList.remove('focus-open');
    renderMarks();
    renderList();
    $('#viewer').focus({ preventScroll: true });
  }

  async function deleteCrop() {
    if (hasContent(crop) && !await Reader.confirm('Delete this crop with its note, drawings and chat?', { title: 'Delete crop', confirmText: 'Delete', danger: true })) return;
    const i = crops.indexOf(crop);
    if (i >= 0) crops.splice(i, 1);
    saveNow();
    closeFocus();
  }

  function setStatus() {
    if (!crop) return;
    const saved = crops.includes(crop);
    ui.status.textContent = `Page ${crop.page} · ${saved ? 'Saved' : 'Draft'}`;
    ui.status.title = saved ? '' : 'A draft is discarded when you leave. It is saved as soon as you write, draw or chat, or press ✓.';
  }

  function applyTint() {
    ui.stage.dataset.tint = crop.tint;
    ui.stage.style.setProperty('--tint', TINT_HEX[crop.tint] ?? '#fff');
  }

  function markLabel() {
    ui.labelDots.forEach((d) => d.setAttribute('aria-pressed', String(d.dataset.c === crop.color)));
  }

  function syncCropMetaUI() {
    if (!crop || !ui.emojiInput) return;
    ui.emojiInput.value = crop.emoji || '';
    if (ui.emojiBtn) {
      ui.emojiBtn.title = crop.emoji ? `Marker emoji: ${crop.emoji} (click to browse all emojis)` : 'Open emoji picker';
    }
  }

  // ------------------------------------------------------------ Layout, image and text layer
  const clipUrl = (scale) => {
    const [x0, y0, x1, y1] = crop.rect;
    return `/api/doc/${fvDocId}/page/${crop.page}/clip.png?x0=${x0}&y0=${y0}&x1=${x1}&y1=${y1}&scale=${scale}`;
  };

  function layout() {
    if (!crop || ui.root.hidden) return;
    const [x0, y0, x1, y1] = crop.rect;
    const cw = x1 - x0, ch = y1 - y0;
    const availW = Math.max(160, ui.scroll.clientWidth - 40);
    k = Math.min(Math.min(availW, 920) / cw, 4 * PT) * zoomMul;       // a very wide line makes reading hard
    W = cw * k;
    H = ch * k;
    ui.stage.style.width = `${W}px`;
    ui.stage.style.height = `${H}px`;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const c of [ui.cHl, ui.cInk]) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    const want = Math.min(8, +(k * dpr).toFixed(2));
    if (!imgScale || Math.abs(want / imgScale - 1) > 0.12) {          // for a small change the image is not re-fetched
      imgScale = want;
      ui.img.src = clipUrl(want);
    }
    ui.zoomLabel.textContent = `${Math.round(zoomMul * 100)}%`;
    drawStrokes();
    buildTextLayer();
  }

  function stepZoom(dir) {
    const i = clamp(ZOOMS.indexOf(zoomMul) + dir, 0, ZOOMS.length - 1);
    zoomMul = ZOOMS[i];
    layout();
  }

  /** Text lines of the page (for the text-selection layer and highlighter snapping); once per crop opening. */
  function ensureLines() {
    if (fvLines) return Promise.resolve(fvLines);
    const docId = fvDocId, page = crop?.page;
    linesReq ||= api(`/api/doc/${docId}/page/${page}/lines`)
      .then(({ lines }) => { if (fvDocId === docId && crop?.page === page) fvLines = lines; return lines; })
      .catch(() => [])
      .finally(() => { linesReq = null; });
    return linesReq;
  }

  async function buildTextLayer() {
    const token = ++textToken;
    ui.text.replaceChildren();
    const lines = await ensureLines();
    if (token !== textToken || !crop || !fvLines) return;
    const [cx0, cy0, cx1, cy1] = crop.rect;
    const spans = lines
      .filter(([a, b, c, d]) => c > cx0 && a < cx1 && d > cy0 && b < cy1)
      .map(([a, b, c, d, text]) => {
        const s = h('span', { text, dir: 'auto' });
        s.style.cssText = `left:${(a - cx0) * k}px;top:${(b - cy0) * k}px;font-size:${(d - b) * k}px`;
        s.dataset.w = String((c - a) * k);
        return s;
      });
    for (const s of spans) ui.text.append(s, document.createElement('br'));
    const widths = spans.map((s) => s.getBoundingClientRect().width);      // read everything first, then write
    spans.forEach((s, j) => { if (widths[j] > 0) s.style.transform = `scaleX(${+s.dataset.w / widths[j]})`; });
  }

  // ------------------------------------------------------------ Tools and colors
  function setTool(t) {
    tool = t;
    ui.toolBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === t)));
    ui.stage.dataset.tool = t;
    renderOpts();
  }

  function renderOpts() {
    const list = tool === 'hl' ? HL_COLORS : tool === 'ul' || tool === 'pen' ? INK_COLORS : null;
    const cur = tool === 'hl' ? hlColor : inkColor;
    ui.opts.hidden = !list;
    ui.snapBtn.hidden = tool !== 'hl' && tool !== 'ul';
    ui.snapBtn.setAttribute('aria-pressed', String(snap));
    ui.snapBtn.title = `Snap to text lines: ${snap ? 'on' : 'off'}`;
    ui.palette.replaceChildren(...(list ?? []).map(([c, label]) => h('button', {
      class: 'fv-sw', type: 'button', title: label, 'aria-label': label, 'aria-pressed': String(c === cur), style: `--c:${c}`,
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
  Reader.on('annotation-snap:change', (val) => { snap = Boolean(val); renderOpts(); });

  const widthOf = (t) => SIZES[t][sizeIdx[t]];

  // ------------------------------------------------------------ Drawing (canvas)
  function drawStrokes() {
    if (!crop) return;
    const dpr = ui.cHl.width / Math.max(1, W);
    for (const [canvas, kinds] of [[ui.cHl, ['hl']], [ui.cInk, ['pen', 'ul']]]) {
      const ctx = canvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineJoin = 'round';
      for (const s of crop.strokes) {
        if (!kinds.includes(s.t)) continue;
        const pts = s.p.map(([x, y]) => [x * W, y * H]);
        ctx.lineWidth = s.w * k;
        ctx.strokeStyle = s.c;
        ctx.lineCap = s.t === 'hl' ? 'butt' : 'round';
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        if (pts.length === 1) ctx.lineTo(pts[0][0] + 0.01, pts[0][1]);
        else if (s.t === 'pen' && pts.length > 2) {
          for (let i = 1; i < pts.length - 1; i++) {                       // smoothing with the midpoint
            ctx.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
          }
          ctx.lineTo(pts.at(-1)[0], pts.at(-1)[1]);
        } else for (const [x, y] of pts.slice(1)) ctx.lineTo(x, y);
        ctx.stroke();
      }
    }
  }

  const pushUndo = () => { undo.push(JSON.stringify(crop.strokes)); if (undo.length > 60) undo.shift(); };
  function doUndo() {
    if (!crop || !undo.length) return;
    crop.strokes = JSON.parse(undo.pop());
    drawStrokes();
    touch();
  }

  function segDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const t = len2 ? clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1) : 0;
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  function eraseAt([nx, ny]) {
    const px = nx * W, py = ny * H, before = crop.strokes.length;
    crop.strokes = crop.strokes.filter((s) => {
      const thr = Math.max(8, s.w * k / 2 + 6);
      const pts = s.p.map(([x, y]) => [x * W, y * H]);
      if (pts.length === 1) return Math.hypot(px - pts[0][0], py - pts[0][1]) > thr;
      return !pts.slice(1).some(([x, y], i) => segDist(px, py, pts[i][0], pts[i][1], x, y) <= thr);
    });
    if (crop.strokes.length === before) return false;
    drawStrokes();
    return true;
  }

  // ---- Snapping to a text line: normalized coordinates (0..1 inside the crop) ⇄ points on the page
  const rectBox = () => { const [x0, y0, x1, y1] = crop.rect; return { x0, y0, cw: x1 - x0, ch: y1 - y0 }; };
  const toPt = ([nx, ny]) => { const { x0, y0, cw, ch } = rectBox(); return [x0 + nx * cw, y0 + ny * ch]; };
  const toNorm = ([px, py]) => { const { x0, y0, cw, ch } = rectBox(); return [(px - x0) / cw, (py - y0) / ch]; };

  /** Underline position for a line: slightly below the baseline. */
  const underY = ([, ly0, , ly1]) => ly1 - (ly1 - ly0) * 0.12;

  /**
   * The text line closest to the point (y) that overlaps horizontally with the range [xa, xb].
   * For underline, distance is measured to the "underline position" (not the line's center), because the underline is drawn under the text and
   * otherwise it would snap to the next line.
   */
  function findLine(xa, xb, y, under = false) {
    let best = null, bestD = Infinity;
    for (const L of fvLines ?? []) {
      const [lx0, ly0, lx1, ly1] = L;
      if (lx1 < xa - 2 || lx0 > xb + 2) continue;
      const d = Math.abs(y - (under ? underY(L) : (ly0 + ly1) / 2));
      if (d <= (ly1 - ly0) * (under ? 0.6 : 0.75) && d < bestD) { best = L; bestD = d; }
    }
    return best;
  }

  /**
   * Builds the final stroke shape from raw movement points: { p: points, w: width (points) }.
   *  - pen: the same points (smoothed while drawing).
   *  - highlighter/underline that is roughly horizontal: flattened, and if the magnet is on it lands exactly on the text line.
   */
  function shape(t, raw) {
    const base = widthOf(t);
    if (t === 'pen' || raw.length < 2) return { p: raw, w: base };
    const first = raw[0], last = raw.at(-1);
    const ys = raw.map((q) => q[1]);

    if (t === 'ul') {
      const flat = Math.abs(last[1] - first[1]) * H < Math.abs(last[0] - first[0]) * W * 0.12;
      if (!flat) return { p: [first, last], w: base };
      const y = (first[1] + last[1]) / 2;
      let a = [first[0], y], b = [last[0], y];
      if (snap) {
        const A = toPt(a), B = toPt(b), line = findLine(Math.min(A[0], B[0]), Math.max(A[0], B[0]), A[1], true);
        if (line) {
          const [lx0, , lx1] = line, yy = underY(line);
          const xa = clamp(A[0], lx0, lx1), xb = clamp(B[0], lx0, lx1);
          if (Math.abs(xb - xa) >= 1) { a = toNorm([xa, yy]); b = toNorm([xb, yy]); }
        }
      }
      return { p: [a, b], w: base };
    }

    // Highlighter: flattened only when drawn roughly along one line; otherwise it stays free
    if ((Math.max(...ys) - Math.min(...ys)) * H > base * k * 0.8) return { p: raw, w: base };
    const y = ys.reduce((s, v) => s + v, 0) / ys.length;
    let a = [first[0], y], b = [last[0], y], w = base;
    if (snap) {
      const A = toPt(a), B = toPt(b), line = findLine(Math.min(A[0], B[0]), Math.max(A[0], B[0]), A[1]);
      if (line) {
        const [lx0, ly0, lx1, ly1] = line, cy = (ly0 + ly1) / 2;
        const xa = clamp(A[0], lx0, lx1), xb = clamp(B[0], lx0, lx1);
        if (Math.abs(xb - xa) >= 1) {
          a = toNorm([xa, cy]); b = toNorm([xb, cy]);
          w = Math.min(base, (ly1 - ly0) * 1.05);        // never exceed the line height so it doesn't spill onto the neighboring line
        }
      }
    }
    return { p: [a, b], w };
  }

  const isRTL = (text) => /[\u0590-\u08FF]/.test(text || '');

  /** All text lines inside the current crop, sorted top-to-bottom, left-to-right. */
  function cropTextLines() {
    if (!crop || !fvLines?.length) return [];
    const [cx0, cy0, cx1, cy1] = crop.rect;
    return fvLines
      .filter(([lx0, ly0, lx1, ly1]) => lx1 > cx0 && lx0 < cx1 && ly1 > cy0 && ly0 < cy1)
      .sort((a, b) => (Math.abs(a[1] - b[1]) > 3 ? a[1] - b[1] : a[0] - b[0]));
  }

  function nearestLineIndex(lines, pt, under) {
    let best = -1, bestScore = Infinity;
    for (let i = 0; i < lines.length; i++) {
      const L = lines[i];
      const [lx0, ly0, lx1, ly1] = L;
      const refY = under ? underY(L) : (ly0 + ly1) / 2;
      const dy = Math.abs(pt[1] - refY);
      const dx = pt[0] < lx0 ? lx0 - pt[0] : pt[0] > lx1 ? pt[0] - lx1 : 0;
      const score = dy * 2 + dx * 0.25;
      if (dy <= (ly1 - ly0) * 1.1 && score < bestScore) {
        best = i;
        bestScore = score;
      }
    }
    return best;
  }

  function buildMultiLineStrokes(t, first, last, base) {
    const lines = cropTextLines();
    if (!lines.length) return null;
    const under = t === 'ul';
    const A = toPt(first), B = toPt(last);
    const iA = nearestLineIndex(lines, A, under);
    const iB = nearestLineIndex(lines, B, under);
    if (iA < 0 || iB < 0 || iA === iB) return null;

    const [cx0, , cx1] = crop.rect;
    const forward = iA < iB;
    const startIdx = forward ? iA : iB;
    const endIdx = forward ? iB : iA;
    const startPt = forward ? A : B;
    const endPt = forward ? B : A;

    const out = [];
    for (let i = startIdx; i <= endIdx; i++) {
      const L = lines[i];
      const [lx0, ly0, lx1, ly1, text] = L;
      const minX = Math.max(lx0, cx0);
      const maxX = Math.min(lx1, cx1);
      if (maxX - minX < 1) continue;

      const rtl = isRTL(text);
      let xa = minX, xb = maxX;
      if (i === startIdx) {
        if (rtl) xb = clamp(startPt[0], minX, maxX);
        else xa = clamp(startPt[0], minX, maxX);
      } else if (i === endIdx) {
        if (rtl) xa = clamp(endPt[0], minX, maxX);
        else xb = clamp(endPt[0], minX, maxX);
      }
      if (Math.abs(xb - xa) < 1) continue;

      const yy = under ? underY(L) : (ly0 + ly1) / 2;
      const w = under ? base : Math.min(base, (ly1 - ly0) * 1.05);
      out.push({ p: [toNorm([xa, yy]), toNorm([xb, yy])], w });
    }
    return out.length ? out : null;
  }

  function shapeStrokes(t, raw) {
    const base = widthOf(t);
    if (snap && (t === 'hl' || t === 'ul') && raw.length >= 2) {
      const multi = buildMultiLineStrokes(t, raw[0], raw.at(-1), base);
      if (multi) return multi;
    }
    return [shape(t, raw)];
  }

  function bindDrawing() {
    const cap = ui.capture;
    cap.addEventListener('pointerdown', (e) => {
      if (!crop || e.button !== 0 || tool === 'select') return;
      e.preventDefault();
      cap.setPointerCapture(e.pointerId);
      const r = ui.stage.getBoundingClientRect();
      const pos = (ev) => [clamp((ev.clientX - r.left) / r.width, 0, 1), clamp((ev.clientY - r.top) / r.height, 0, 1)];
      const dist = (a, b) => Math.hypot((a[0] - b[0]) * W, (a[1] - b[1]) * H);       // distance in pixels
      const t = tool, first = pos(e), raw = [first];
      pushUndo();
      let activeCount = 0, changed = false;
      const color = t === 'hl' ? hlColor : inkColor;
      if (t === 'eraser') changed = eraseAt(first);
      else {
        crop.strokes.push({ t, c: color, w: widthOf(t), p: [first] });
        activeCount = 1;
      }
      const apply = () => {
        const shaped = shapeStrokes(t, raw);
        crop.strokes.splice(crop.strokes.length - activeCount, activeCount,
          ...shaped.map((s) => ({ t, c: color, w: s.w, p: s.p })));
        activeCount = shaped.length;
        drawStrokes();
      };

      const move = (ev) => {
        // the tiny events between two frames are read too; the stroke becomes smoother and more accurate
        const batch = ev.getCoalescedEvents?.() ?? [];
        for (const c of batch.length ? batch : [ev]) {
          const p = pos(c);
          if (t === 'eraser') { if (eraseAt(p)) changed = true; } else if (dist(p, raw.at(-1)) >= 0.6) raw.push(p);
        }
        if (t !== 'eraser') apply();
      };
      const up = (ev) => {
        cap.removeEventListener('pointermove', move);
        cap.removeEventListener('pointerup', up);
        cap.removeEventListener('pointercancel', up);
        const p = pos(ev);                                                              // the last point is recorded too
        if (t === 'eraser') { if (eraseAt(p)) changed = true; }
        else if (dist(p, raw.at(-1)) >= 0.3) raw.push(p);
        if (t !== 'eraser') {
          const tiny = raw.length < 2 || dist(raw[0], raw.at(-1)) < 4;
          if (tiny && t !== 'pen') crop.strokes.splice(crop.strokes.length - activeCount, activeCount);
          else {
            if (t === 'pen' && raw.length === 1) raw.push([...first]);                  // a click with the pen = a dot
            apply();
            changed = true;
          }
          drawStrokes();
        }
        if (changed) touch(); else undo.pop();
      };
      cap.addEventListener('pointermove', move);
      cap.addEventListener('pointerup', up);
      cap.addEventListener('pointercancel', up);
    });
  }

  // ------------------------------------------------------------ Sending to the notebook
  async function sendToNotebook() {
    if (!Reader.notebook) { Reader.toast('The notebook plugin is not available.'); return; }
    const [x0, y0, x1, y1] = crop.rect, page = crop.page, note = crop.note.trim();
    let text = '';
    try {
      ({ text } = await api(`/api/doc/${fvDocId}/page/${page}/rect-text?x0=${x0}&y0=${y0}&x1=${x1}&y1=${y1}`));
    } catch { /* document closed */ }
    let n = 0;
    if (text) { await Reader.notebook.add(text, page); n++; }
    if (note) { await Reader.notebook.add(note, page); n++; }
    Reader.toast(n ? `Added ${n} ${n === 1 ? 'item' : 'items'} to the notebook.` : 'No text found in this section (it may be a scanned image).');
  }

  // ------------------------------------------------------------ "Crops" tab
  let listEl, hintEl;

  function cropCard(c) {
    const cw = c.rect[2] - c.rect[0];
    const thumb = h('div', { class: 'crop-thumb tintable', 'data-tint': c.tint, style: `--tint:${TINT_HEX[c.tint] ?? '#fff'}` },
      h('img', { loading: 'lazy', alt: '', src: `/api/doc/${state.doc.id}/page/${c.page}/clip.png?x0=${c.rect[0]}&y0=${c.rect[1]}&x1=${c.rect[2]}&y1=${c.rect[3]}&scale=${clamp(300 / cw, 0.3, 3).toFixed(2)}` }));
    const headEl = (c.emoji || (c.title || '').trim())
      ? h('div', { class: 'crop-card-head' },
        c.emoji ? h('span', { class: 'crop-card-emoji', text: c.emoji }) : '',
        (c.title || '').trim() ? h('span', { class: 'crop-card-title', dir: 'auto', text: c.title.trim() }) : '')
      : '';
    const open = h('button', { class: 'crop-open', type: 'button', title: 'Open this crop', onclick: () => openFocus(c) },
      thumb,
      headEl,
      h('span', { class: 'crop-note', dir: 'auto', text: c.note.trim() || (c.strokes.length ? 'Drawings only' : c.chat?.length ? 'Gemini chat' : 'No note') }));
    return h('article', { class: 'crop-card', 'data-color': c.color },
      open,
      h('div', { class: 'crop-meta' },
        h('span', { text: `Page ${c.page}` }),
        c.chat?.length ? h('span', { title: 'Has a Gemini chat' }, icon('sparkles')) : '',
        h('span', { class: 'spacer' }),
        h('button', {
          class: 'note-btn', type: 'button', text: 'Delete',
          onclick: async () => {
            if (hasContent(c) && !await Reader.confirm('Delete this crop?', { title: 'Delete crop', confirmText: 'Delete', danger: true })) return;
            crops.splice(crops.indexOf(c), 1);
            if (crop === c) closeFocus();
            renderMarks();
            renderList();
            saveNow();
          },
        })));
  }

  function renderList() {
    if (!listEl) return;
    const sorted = crops.slice().sort((a, b) => a.page - b.page || a.rect[1] - b.rect[1]);
    hintEl.textContent = !state.doc
      ? 'Open a PDF first.'
      : crops.length ? ''
        : 'Use the crop button (or press C) to select part of a page and read just that. Crops where you write, draw or chat with Gemini are kept here.';
    listEl.replaceChildren(...(state.doc ? sorted.map(cropCard) : []));
    Reader.setTabTitle('crops', crops.length ? `Crops (${crops.length})` : 'Crops');
  }

  Reader.addTab({
    id: 'crops', title: 'Crops',
    init(panel) {
      hintEl = h('p', { class: 'hint' });
      listEl = h('div', { class: 'crop-list' });
      panel.append(hintEl, listEl);
      renderList();
    },
    onShow() { renderList(); },
  });

  // ------------------------------------------------------------ With every document
  Reader.on('doc:open', (info) => {
    if (crop) closeFocus();
    if (saveTimer) saveNow();                           // changes to the previous document must not be lost
    setCropping(false);
    const hash = docHash = info.hash;
    crops = [];
    renderMarks();
    renderList();
    api(`/api/crops/${hash}`)
      .then(({ crops: saved }) => { if (docHash === hash) { crops = saved; renderMarks(); renderList(); } })
      .catch(() => Reader.toast('Could not read crops.'));
  });
  Reader.on('doc:close', () => {
    if (crop) closeFocus();
    if (saveTimer) saveNow();
    setCropping(false);
    docHash = null;
    crops = [];
    renderMarks();
    renderList();
  });
  Reader.on('zoom:change', () => renderMarks());        // pages are not rebuilt, but just to be safe

  // ------------------------------------------------------------ Button, shortcuts and UI for plugins
  ui.cropBtn = h('button', { class: 'icon-btn needs-doc', id: 'btn-crop', type: 'button', title: 'Crop & focus (C)', 'aria-label': 'Crop and focus', onclick: () => setCropping(!cropping) });
  ui.cropBtn.append(icon('crop'));
  $('#btn-theme').before(ui.cropBtn);

  document.addEventListener('keydown', (e) => {
    if (document.querySelector('.ctx-menu')) return;                      // Esc Esc closes the menu first
    if (e.key === 'Escape') {
      if (crop) { closeFocus(); e.preventDefault(); }
      else if (cropping) setCropping(false);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) {
      if (crop && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.target.matches('input, textarea')) {
        e.preventDefault();
        doUndo();
      }
      return;
    }
    if (e.target.matches('input, textarea, select') || !state.doc) return;
    const key = e.key.toLowerCase();
    if (crop) {
      if (KEYS[key]) { setTool(KEYS[key]); e.preventDefault(); }
      return;
    }
    if (key === 'c' && !document.body.classList.contains('notebook-open') && !document.body.classList.contains('pomo-open') && !document.querySelector('dialog[open]')) { setCropping(!cropping); e.preventDefault(); }
  });

  Reader.focus = {
    get crop() { return crop; },
    get docId() { return fvDocId; },
    addPane, showPane, touch, close: closeFocus,
    /** Appends text to the end of the crop's note. */
    appendNote(text) {
      if (!crop) return;
      crop.note = crop.note.trim() ? `${crop.note.trimEnd()}\n\n${text}` : text;
      ui.note.value = crop.note;
      touch();
    },
  };

  buildFocus();
})();
