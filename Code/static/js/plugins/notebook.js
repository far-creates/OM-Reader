/* Notebook plugin: a note file independent of PDFs, with clips from several different files.
 *
 *  - Select text on a page -> right-click -> "Add to notebook".
 *  - v2.7: Right-click anywhere on a PDF page -> "Add note here…" -> set emoji, title, notebook,
 *    and note content. Saves to the open notebook (or any manually selected notebook) with origin doc
 *    metadata, and leaves a clickable emoji marker pinned on the page (hover to view title).
 *  - v2.6: Open any notebook in the main window as expandable/collapsible note cards (Notebook Board).
 *  - Storage: server side, in data/notebooks/ (Python half: plugins/notebook.py)
 *
 * For other plugins: Reader.notebook.add(text, page), Reader.notebook.openBoard(), Reader.notebook.closeBoard()
 */
(() => {
  const { h, api, state, icon } = Reader;
  const $ = (sel, root = document) => root.querySelector(sel);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  const TAB_ID = 'notebook';
  const TAB_TITLE = 'Notebook';
  const COLORS = [['yellow', 'Yellow'], ['pink', 'Pink'], ['green', 'Green'], ['blue', 'Blue']];
  const NOTE_EMOJIS = [
    '📝', '💡', '⭐', '❓', '📌', '🔥', '✅', '⚠️',
    '🧠', '💬', '🔖', '🎯', '📖', '🔍', '❤️', '🚩',
  ];
  const LS_KEY = 'pdfreader:notebook';
  const JSON_HEADERS = { 'Content-Type': 'application/json' };

  let panel, selectEl, listEl, hintEl, filterRow, filterEl;
  let renameBtn, deleteBtn, newClipBtn, copyAllBtn, exportBtn, openBoardBtn, toolbarBoardBtn;
  let notebooks = [];          // summary of all notebooks: [{id, name, count}]
  let nb = null;               // current notebook {id, name, clips}; always mutated in place (never replaced)
  let filter = '';             // source-file key used for filtering; empty = all
  let boardQuery = '';         // search query in main-window board
  let boardColor = '';         // color filter in main-window board ('', 'yellow', 'pink', 'green', 'blue')
  let boardOpen = false;
  const openCards = new Set(); // clip IDs currently expanded in the main-window board
  const boardUI = {};
  let docPins = [];            // pinned notes for current PDF: [{ notebookId, notebookName, clip }]
  let ready = Promise.resolve();
  let saveTimer = null;

  const newId = () => crypto.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const srcKey = (c) => c.hash || c.file;
  const refOf = (c) => [c.file, c.page ? `page ${c.page}` : ''].filter(Boolean).join(', ');
  const clipHeading = (c) => {
    const t = (c.title || '').trim();
    if (t) return t;
    const firstLine = (c.text || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
    if (!firstLine) return 'Untitled note';
    return firstLine.length > 72 ? `${firstLine.slice(0, 72)}…` : firstLine;
  };
  const clipAsText = (c) => {
    const emoji = (c.emoji || '').trim();
    const title = (c.title || '').trim();
    const heading = [emoji, title].filter(Boolean).join(' ');
    const text = (c.text || '').trim(), ref = refOf(c);
    const body = heading && text ? `${heading}\n${text}` : (heading || text);
    return ref ? `${body}\n— ${ref}` : body;
  };
  const visibleClips = () => (nb ? nb.clips.filter((c) => !filter || srcKey(c) === filter) : []);
  const boardVisibleClips = () => {
    const q = boardQuery.trim().toLowerCase();
    return visibleClips().filter((c) => {
      if (boardColor && c.color !== boardColor) return false;
      if (!q) return true;
      return (c.title || '').toLowerCase().includes(q)
        || (c.emoji || '').toLowerCase().includes(q)
        || (c.text || '').toLowerCase().includes(q)
        || (c.file || '').toLowerCase().includes(q);
    });
  };

  // ---------------------------------------------------------------- Storage
  function saveNow(target = nb, keepalive = false) {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!target) return Promise.resolve();
    return fetch(`/api/notebooks/${target.id}`, {
      method: 'PUT', keepalive, headers: JSON_HEADERS,
      body: JSON.stringify({ name: target.name, clips: target.clips }),
    }).then((r) => {
      if (!r.ok) throw new Error(r.statusText);
      if (!keepalive && state.doc) loadDocPins();
    }).catch(() => Reader.toast('Could not save the notebook.'));
  }

  function saveSoon() {
    clearTimeout(saveTimer);
    const target = nb;
    saveTimer = setTimeout(() => saveNow(target), 600);
  }

  // if a save was pending when the page was closed, send it now
  window.addEventListener('pagehide', () => { if (saveTimer) saveNow(nb, true); });

  // ---------------------------------------------------------------- Notebooks
  async function createNotebook(name) {
    const created = await api('/api/notebooks', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ name }) });
    notebooks.unshift({ id: created.id, name: created.name, count: 0 });
    return created.id;
  }

  async function openNotebook(id) {
    if (saveTimer) await saveNow();                 // changes to the previous notebook must not be lost
    const loaded = await api(`/api/notebooks/${id}`);
    nb = {
      id: loaded.id,
      name: loaded.name,
      clips: loaded.clips.map((c) => ({ title: '', emoji: '', anchor: null, ...c })),
    };
    filter = '';
    boardQuery = '';
    boardColor = '';
    openCards.clear();
    if (boardUI.search) boardUI.search.value = '';
    try { localStorage.setItem(LS_KEY, id); } catch { /* ignore */ }
    render();
  }

  async function boot() {
    try {
      ({ notebooks } = await api('/api/notebooks'));
      if (!notebooks.length) await createNotebook('My notebook');
      let saved = null;
      try { saved = localStorage.getItem(LS_KEY); } catch { /* ignore */ }
      await openNotebook(notebooks.find((n) => n.id === saved)?.id ?? notebooks[0].id);
      if (state.doc) loadDocPins();
    } catch {
      Reader.toast('Could not load notebooks.');
      render();
    }
  }

  async function switchTo(id) {
    try { await openNotebook(id); } catch { Reader.toast('Could not open the notebook.'); render(); }
  }

  async function newNotebook() {
    const name = await Reader.prompt('New notebook name:', `Notebook ${notebooks.length + 1}`, { title: 'New notebook', placeholder: 'Notebook name', confirmText: 'Create' });
    if (name === null) return;
    try { await openNotebook(await createNotebook(name)); } catch { Reader.toast('Could not create the notebook.'); }
  }

  async function renameNotebook() {
    if (!nb) return;
    const name = (await Reader.prompt('Notebook name:', nb.name, { title: 'Rename notebook', placeholder: 'Notebook name', confirmText: 'Rename' }))?.trim();
    if (!name) return;
    nb.name = name;
    const entry = notebooks.find((n) => n.id === nb.id);
    if (entry) entry.name = name;
    render();
    saveNow();
  }

  async function deleteNotebook() {
    if (!nb || !await Reader.confirm(`Delete the notebook “${nb.name}” and its ${nb.clips.length} ${nb.clips.length === 1 ? 'clip' : 'clips'} permanently?`, { title: 'Delete notebook', confirmText: 'Delete', danger: true })) return;
    const id = nb.id;
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
      await api(`/api/notebooks/${id}`, { method: 'DELETE' });
      notebooks = notebooks.filter((n) => n.id !== id);
      nb = null;
      if (!notebooks.length) await createNotebook('My notebook');
      await openNotebook(notebooks[0].id);
      loadDocPins();
    } catch { Reader.toast('Could not delete the notebook.'); render(); }
  }

  // ---------------------------------------------------------------- Clips
  async function addClip(text = '', page = null, { focus = false, openInBoard = false, title = '', emoji = '', anchor = null, color = 'yellow' } = {}) {
    await ready;
    if (!nb) return null;
    const doc = state.doc;
    const clip = {
      id: newId(), emoji, title, text, color, anchor, created: Date.now(),
      file: doc?.filename ?? '', hash: doc?.hash ?? '', page: doc ? page : null,
    };
    nb.clips.push(clip);
    filter = '';
    if (openInBoard) {
      boardQuery = '';
      boardColor = '';
      if (boardUI.search) boardUI.search.value = '';
      openCards.add(clip.id);
    }
    render();
    await saveNow();
    if (openInBoard && boardOpen) {
      const card = boardUI.grid?.querySelector(`[data-clip-id="${CSS.escape(clip.id)}"]`);
      card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      card?.querySelector('.nb-card-body')?.focus();
    } else if (focus) {
      const tas = listEl.querySelectorAll('textarea');
      tas[tas.length - 1]?.focus();
    }
    return clip;
  }

  function move(clip, dir, list = visibleClips()) {
    const other = list[list.indexOf(clip) + dir];
    if (!other) return;
    const i = nb.clips.indexOf(clip), j = nb.clips.indexOf(other);
    [nb.clips[i], nb.clips[j]] = [nb.clips[j], nb.clips[i]];
    render();
    saveNow();
  }

  async function removeClip(clip) {
    if ((clip.text.trim() || (clip.title || '').trim())
        && !await Reader.confirm('Delete this clip?', { title: 'Delete clip', confirmText: 'Delete', danger: true })) return;
    const idx = nb.clips.indexOf(clip);
    if (idx >= 0) nb.clips.splice(idx, 1);
    openCards.delete(clip.id);
    render();
    saveNow();
  }

  function copyAll(list = visibleClips()) {
    const text = list.filter((c) => c.text.trim() || (c.title || '').trim()).map(clipAsText).join('\n\n');
    if (!text) { Reader.toast('There are no clips to copy.'); return; }
    navigator.clipboard.writeText(text).then(() => Reader.toast('All clips copied with their references.'));
  }

  async function exportMarkdown() {
    if (!nb) return;
    await saveNow();
    const a = h('a', { href: `/api/notebooks/${nb.id}/export.md`, download: '', hidden: '' });
    document.body.append(a);
    a.click();
    a.remove();
  }

  // ---------------------------------------------------------------- Pinned Document Notes (v2.7)
  async function loadDocPins() {
    if (!state.doc) {
      docPins = [];
      renderDocPins();
      return;
    }
    const hash = state.doc.hash;
    try {
      const { pins = [] } = await api(`/api/notebooks/pins/${hash}`);
      if (state.doc?.hash === hash) {
        docPins = pins;
        renderDocPins();
      }
    } catch { /* ignore */ }
  }

  let dragPinState = null;

  function findDropPage(cx, cy) {
    const viewer = $('#viewer');
    if (viewer) {
      const vr = viewer.getBoundingClientRect();
      if (cx < vr.left || cx > vr.right || cy < vr.top || cy > vr.bottom) return null;
    }
    const pages = [...document.querySelectorAll('#pages .page')];
    if (!pages.length) return null;
    let best = null, bestDist = Infinity;
    for (const pageEl of pages) {
      const r = pageEl.getBoundingClientRect();
      const dx = cx < r.left ? r.left - cx : cx > r.right ? cx - r.right : 0;
      const dy = cy < r.top ? r.top - cy : cy > r.bottom ? cy - r.bottom : 0;
      const d = Math.hypot(dx, dy);
      if (d === 0) return pageEl;
      if (d < bestDist) { bestDist = d; best = pageEl; }
    }
    return bestDist <= 120 ? best : null;
  }

  function startPinDrag(e, pinBtn, entry) {
    if (e.button !== 0 || document.body.classList.contains('cropping')) return;
    e.stopPropagation();

    const { notebookId, clip } = entry;
    const startX = e.clientX;
    const startY = e.clientY;
    const pinRect = pinBtn.getBoundingClientRect();
    const offX = e.clientX - (pinRect.left + pinRect.width / 2);
    const offY = e.clientY - (pinRect.top + pinRect.height / 2);

    let dragging = false;
    let ghost = null;
    let hoveredPage = null;
    let rafId = 0;
    let lastClientX = e.clientX;
    let lastClientY = e.clientY;

    const viewer = $('#viewer');

    const updateHover = () => {
      const cx = lastClientX - offX;
      const cy = lastClientY - offY;
      if (ghost) {
        ghost.style.left = `${cx}px`;
        ghost.style.top = `${cy}px`;
      }
      const target = findDropPage(cx, cy);
      if (target !== hoveredPage) {
        hoveredPage?.classList.remove('pin-drop-target');
        hoveredPage = target;
        hoveredPage?.classList.add('pin-drop-target');
      }
    };

    const autoScrollLoop = () => {
      if (!dragging || !viewer) return;
      const vr = viewer.getBoundingClientRect();
      const edge = 56;
      let dy = 0;
      if (lastClientY < vr.top + edge) dy = -Math.ceil(((vr.top + edge) - lastClientY) / 4);
      else if (lastClientY > vr.bottom - edge) dy = Math.ceil((lastClientY - (vr.bottom - edge)) / 4);
      if (dy !== 0) {
        viewer.scrollTop += dy;
        updateHover();
      }
      rafId = requestAnimationFrame(autoScrollLoop);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      window.removeEventListener('keydown', onKeyDown, true);
      cancelAnimationFrame(rafId);
      ghost?.remove();
      ghost = null;
      hoveredPage?.classList.remove('pin-drop-target');
      hoveredPage = null;
      pinBtn.classList.remove('is-drag-origin');
      document.body.classList.remove('dragging-pin');
      dragPinState = null;
    };

    const onKeyDown = (ev) => {
      if (ev.key === 'Escape' && dragging) {
        ev.preventDefault();
        ev.stopPropagation();
        cleanup();
      }
    };

    const onMove = (ev) => {
      lastClientX = ev.clientX;
      lastClientY = ev.clientY;
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
        dragging = true;
        dragPinState = { clipId: clip.id };
        pinBtn.classList.add('is-drag-origin');
        document.body.classList.add('dragging-pin');
        ghost = h('div', {
          class: 'doc-note-pin doc-note-pin-ghost',
          'data-color': clip.color || 'yellow',
        }, h('span', { class: 'doc-note-pin-emoji', text: (clip.emoji || '').trim() || '📝' }));
        document.body.append(ghost);
        rafId = requestAnimationFrame(autoScrollLoop);
      }
      ev.preventDefault();
      updateHover();
    };

    const onCancel = () => cleanup();

    const onUp = async (ev) => {
      const wasDragging = dragging;
      lastClientX = ev.clientX;
      lastClientY = ev.clientY;
      const cx = lastClientX - offX;
      const cy = lastClientY - offY;
      const targetPageEl = wasDragging ? findDropPage(cx, cy) : null;
      cleanup();

      if (!wasDragging) return;

      // Suppress the synthetic click event that fires right after pointerup
      pinBtn.dataset.suppressClick = '1';
      setTimeout(() => { delete pinBtn.dataset.suppressClick; }, 60);

      if (!targetPageEl || !state.doc) return;
      const r = targetPageEl.getBoundingClientRect();
      const newPage = +targetPageEl.dataset.index + 1;
      const newAnchor = [
        +clamp((cx - r.left) / Math.max(1, r.width), 0.015, 0.985).toFixed(5),
        +clamp((cy - r.top) / Math.max(1, r.height), 0.015, 0.985).toFixed(5),
      ];

      const oldPage = clip.page;
      clip.page = newPage;
      clip.anchor = newAnchor;

      // Update in-memory open notebook immediately if it owns this clip
      if (nb && nb.id === notebookId) {
        const local = nb.clips.find((c) => c.id === clip.id);
        if (local) {
          local.page = newPage;
          local.anchor = newAnchor;
        }
        if (oldPage !== newPage) render();
      }
      renderDocPins();

      try {
        await api(`/api/notebooks/${notebookId}/clip`, {
          method: 'POST', headers: JSON_HEADERS,
          body: JSON.stringify({ clip }),
        });
        if (oldPage !== newPage) Reader.toast(`Note moved to page ${newPage}.`);
      } catch {
        Reader.toast('Could not save note position.');
        loadDocPins();
      }
    };

    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    window.addEventListener('keydown', onKeyDown, true);
  }

  function renderDocPins() {
    document.querySelectorAll('#pages .page > .doc-note-pins').forEach((n) => n.remove());
    if (!state.doc || !docPins.length) return;
    document.querySelectorAll('#pages .page').forEach((pageEl) => {
      const pageNum = +pageEl.dataset.index + 1;
      const list = docPins.filter((p) => p.clip.page === pageNum && Array.isArray(p.clip.anchor));
      if (!list.length) return;
      pageEl.append(h('div', { class: 'doc-note-pins' }, ...list.map((entry) => {
        const { notebookId, notebookName, clip } = entry;
        const title = (clip.title || '').trim();
        const tipText = title || (clip.text || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 60) || 'Untitled note';
        const fullTooltip = `${tipText}${notebookName ? ` — ${notebookName}` : ''} (drag to move, click to open)`;
        const pinBtn = h('button', {
          class: 'doc-note-pin', type: 'button', 'data-color': clip.color || 'yellow',
          style: `left:${clip.anchor[0] * 100}%;top:${clip.anchor[1] * 100}%`,
          title: fullTooltip, 'aria-label': `Note: ${tipText}`,
          onpointerdown: (e) => startPinDrag(e, pinBtn, entry),
          onclick: (e) => {
            e.stopPropagation();
            if (pinBtn.dataset.suppressClick) return;
            openPinNoteModal({ existing: clip, notebookId });
          },
        },
          h('span', { class: 'doc-note-pin-emoji', text: (clip.emoji || '').trim() || '📝' }),
          h('span', { class: 'doc-note-pin-tip', dir: 'auto', text: tipText }));
        return pinBtn;
      })));
    });
  }

  async function openPinNoteModal({ existing = null, notebookId = null, page = null, anchor = null, initialText = '' } = {}) {
    await ready;
    if (!notebooks.length) await createNotebook('My notebook');
    if (saveTimer) await saveNow();

    const isEdit = Boolean(existing);
    const originDoc = state.doc;
    const notePage = existing?.page ?? page ?? state.page;
    const noteAnchor = existing?.anchor ?? anchor;
    const noteFile = existing?.file || originDoc?.filename || '';
    const noteHash = existing?.hash || originDoc?.hash || '';

    let selectedEmoji = (existing?.emoji || '').trim() || '📝';
    let selectedColor = existing?.color || 'yellow';
    let targetNbId = notebookId || nb?.id || notebooks[0]?.id;
    const originalNbId = isEdit ? notebookId : null;

    const closeBtn = h('button', {
      class: 'icon-btn', type: 'button', title: 'Close', 'aria-label': 'Close',
      onclick: () => closeModal(),
    }, icon('x'));

    // Open Emoji selector: recent/quick strip + full searchable picker button + direct custom input (Win + .)
    const quickEmojis = [...new Set([selectedEmoji, ...(window.EmojiPicker?.getRecent?.() || NOTE_EMOJIS)])].slice(0, 12);
    const emojiCustom = h('input', {
      class: 'doc-note-emoji-custom', type: 'text', value: selectedEmoji, maxlength: '16',
      placeholder: 'Any…', title: 'Type or paste any emoji (or press Win + .)', 'aria-label': 'Custom emoji',
    });
    const emojiButtons = quickEmojis.map((em) => h('button', {
      class: 'emoji-opt', type: 'button', text: em, 'aria-label': `Emoji ${em}`,
      'aria-pressed': String(em === selectedEmoji),
      onclick: () => setSelectedEmoji(em),
    }));
    const moreEmojisBtn = h('button', {
      class: 'btn doc-note-more-emoji', type: 'button',
      title: 'Browse and search all emojis', text: 'All emojis ▾',
      onclick: (e) => {
        e.stopPropagation();
        window.EmojiPicker?.open(moreEmojisBtn, {
          value: selectedEmoji,
          allowClear: false,
          onSelect: (em) => { if (em) setSelectedEmoji(em); },
        });
      },
    });

    function setSelectedEmoji(em) {
      selectedEmoji = (em || '').trim() || '📝';
      emojiCustom.value = selectedEmoji;
      window.EmojiPicker?.recordRecent(selectedEmoji);
      emojiButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.textContent === selectedEmoji)));
    }
    emojiCustom.addEventListener('input', () => {
      const val = emojiCustom.value.trim();
      selectedEmoji = val || '📝';
      emojiButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.textContent === selectedEmoji)));
    });

    const titleInput = h('input', {
      type: 'text', dir: 'auto', maxlength: '160',
      value: existing?.title || '',
      placeholder: 'Note title (shown when hovering over the emoji)…',
      'aria-label': 'Note title',
    });

    const nbSelect = h('select', { class: 'doc-note-nb-select', 'aria-label': 'Destination notebook' });
    function fillNbSelect() {
      nbSelect.replaceChildren(...notebooks.map((n) => h('option', { value: n.id, text: n.name })));
      if (targetNbId && notebooks.some((n) => n.id === targetNbId)) nbSelect.value = targetNbId;
      else if (notebooks[0]) { targetNbId = notebooks[0].id; nbSelect.value = targetNbId; }
    }
    fillNbSelect();
    nbSelect.addEventListener('change', () => { targetNbId = nbSelect.value; });

    const addNbQuickBtn = h('button', {
      class: 'btn', type: 'button', text: '+ New', title: 'Create a new notebook',
      onclick: async () => {
        const name = await Reader.prompt('New notebook name:', `Notebook ${notebooks.length + 1}`, {
          title: 'New notebook', placeholder: 'Notebook name', confirmText: 'Create',
        });
        if (name === null) return;
        try {
          const createdId = await createNotebook(name);
          targetNbId = createdId;
          fillNbSelect();
          render();
        } catch { Reader.toast('Could not create the notebook.'); }
      },
    });

    const colorDots = COLORS.map(([c, label]) => h('button', {
      class: 'note-dot', type: 'button', 'data-c': c, title: label, 'aria-label': label,
      'aria-pressed': String(c === selectedColor),
      onclick: () => {
        selectedColor = c;
        colorDots.forEach((d) => d.setAttribute('aria-pressed', String(d.dataset.c === c)));
      },
    }));

    const textArea = h('textarea', {
      class: 'doc-note-textarea', dir: 'auto', rows: '5',
      placeholder: 'Write your note…', 'aria-label': 'Note content',
    });
    textArea.value = existing ? existing.text : initialText;

    const originText = noteFile ? `${noteFile}${notePage ? ` · Page ${notePage}` : ''}` : (notePage ? `Page ${notePage}` : 'Document note');

    const saveBtn = h('button', { class: 'btn primary', type: 'submit', text: isEdit ? 'Save & Close' : 'Save note' });
    const cancelBtn = h('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => closeModal() });
    const deleteBtn = isEdit ? h('button', {
      class: 'btn danger', type: 'button', text: 'Delete',
      onclick: async () => {
        if (!await Reader.confirm('Delete this note and remove its marker from the document?', {
          title: 'Delete note', confirmText: 'Delete', danger: true,
        })) return;
        try {
          await api(`/api/notebooks/${originalNbId}/clip/${encodeURIComponent(existing.id)}`, { method: 'DELETE' });
          if (nb && nb.id === originalNbId) {
            nb.clips = nb.clips.filter((c) => c.id !== existing.id);
            openCards.delete(existing.id);
            render();
          }
          await loadDocPins();
          Reader.toast('Note deleted.');
          closeModal();
        } catch { Reader.toast('Could not delete note.'); }
      },
    }) : '';

    const form = h('form', {
      class: 'modal-body doc-note-form',
      onsubmit: async (e) => {
        e.preventDefault();
        const chosenEmoji = (selectedEmoji || '').trim() || '📝';
        window.EmojiPicker?.recordRecent(chosenEmoji);
        const clip = {
          id: existing?.id || newId(),
          emoji: chosenEmoji,
          title: titleInput.value.trim(),
          text: textArea.value,
          color: selectedColor,
          file: noteFile,
          hash: noteHash,
          page: notePage,
          anchor: noteAnchor,
          created: existing?.created || Date.now(),
        };
        if (!clip.title && !clip.text.trim()) {
          Reader.toast('Enter a title or note content before saving.');
          titleInput.focus();
          return;
        }
        saveBtn.disabled = true;
        try {
          const res = await api(`/api/notebooks/${targetNbId}/clip`, {
            method: 'POST', headers: JSON_HEADERS,
            body: JSON.stringify({ clip, from_notebook_id: originalNbId }),
          });
          if (nb) {
            if (originalNbId && originalNbId === nb.id && targetNbId !== nb.id) {
              nb.clips = nb.clips.filter((c) => c.id !== res.clip.id);
              openCards.delete(res.clip.id);
            }
            if (nb.id === targetNbId) {
              const idx = nb.clips.findIndex((c) => c.id === res.clip.id);
              if (idx >= 0) nb.clips[idx] = { ...res.clip };
              else nb.clips.push({ ...res.clip });
            }
            render();
          }
          await loadDocPins();
          Reader.toast(isEdit ? `Saved to “${res.notebookName}”.` : `Note pinned and saved to “${res.notebookName}”.`);
          closeModal();
        } catch (err) {
          Reader.toast(err.message || 'Could not save note.');
          saveBtn.disabled = false;
        }
      },
    },
      h('div', { class: 'doc-note-field' },
        h('span', { class: 'doc-note-label', text: 'Emoji marker (pick any or press Win + .)' }),
        h('div', { class: 'doc-note-emoji-bar' }, ...emojiButtons, emojiCustom, moreEmojisBtn)),
      h('label', { class: 'doc-note-field' },
        h('span', { class: 'doc-note-label', text: 'Title' }),
        titleInput),
      h('div', { class: 'doc-note-field' },
        h('span', { class: 'doc-note-label', text: 'Notebook & color' }),
        h('div', { class: 'doc-note-row' },
          nbSelect, addNbQuickBtn,
          h('div', { class: 'doc-note-colors', role: 'group', 'aria-label': 'Note color' }, ...colorDots))),
      h('label', { class: 'doc-note-field' },
        h('span', { class: 'doc-note-label', text: 'Note' }),
        textArea),
      h('div', { class: 'doc-note-origin', title: originText }, icon('note'), h('span', { dir: 'auto', text: originText })),
      h('div', { class: 'doc-note-actions' }, deleteBtn, h('span', { class: 'spacer' }), cancelBtn, saveBtn));

    const dlg = h('dialog', { class: 'modal popup-dialog doc-note-modal', 'aria-label': isEdit ? 'Edit document note' : 'New document note' },
      h('header', { class: 'modal-head' },
        h('h2', { text: isEdit ? 'Document note' : 'Add note on document' }),
        closeBtn),
      form);

    function closeModal() {
      window.EmojiPicker?.close();
      if (dlg.open) dlg.close();
      dlg.remove();
    }
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); closeModal(); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) closeModal(); });
    document.body.append(dlg);
    dlg.showModal();
    if (!titleInput.value) titleInput.focus();
    else textArea.focus();
  }

  // ---------------------------------------------------------------- Live sync helpers
  function syncSidebarClip(clip) {
    const card = listEl?.querySelector(`[data-clip-id="${CSS.escape(clip.id)}"]`);
    if (!card) return;
    const ta = card.querySelector('textarea');
    if (ta && ta !== document.activeElement && ta.value !== clip.text) {
      ta.value = clip.text;
      fit(ta);
    }
    card.dataset.color = clip.color;
    card.querySelectorAll('.note-dot').forEach((d) => d.setAttribute('aria-pressed', String(d.dataset.c === clip.color)));
  }

  function syncBoardClip(clip) {
    if (!boardOpen || !boardUI.grid) return;
    const card = boardUI.grid.querySelector(`[data-clip-id="${CSS.escape(clip.id)}"]`);
    if (!card) return;
    card.dataset.color = clip.color;
    const ta = card.querySelector('.nb-card-body');
    if (ta && ta !== document.activeElement && ta.value !== clip.text) {
      ta.value = clip.text;
      fit(ta);
    }
    const prev = card.querySelector('.nb-card-preview');
    if (prev) prev.textContent = clip.text.trim() || 'Empty note — click to write…';
    const heading = card.querySelector('.nb-card-heading');
    if (heading) {
      heading.replaceChildren(
        clip.emoji ? h('span', { class: 'nb-card-emoji', text: clip.emoji }) : '',
        clipHeading(clip));
    }
    card.querySelectorAll('.note-dot').forEach((d) => d.setAttribute('aria-pressed', String(d.dataset.c === clip.color)));
  }

  // ---------------------------------------------------------------- Main Window Notebook Board
  function syncBoardOverlay() {
    if (!boardUI.root || boardUI.root.hidden) return;
    const v = $('#viewer').getBoundingClientRect(), m = $('.main').getBoundingClientRect();
    boardUI.root.style.left = `${v.left - m.left}px`;
    boardUI.root.style.top = `${v.top - m.top}px`;
    boardUI.root.style.width = `${v.width}px`;
    boardUI.root.style.height = `${v.height}px`;
  }

  function buildBoard() {
    const backBtn = h('button', {
      class: 'fv-btn fv-back nb-board-back', type: 'button',
      title: 'Close notebook view (Esc)', onclick: closeBoard,
    }, icon('back'), h('span', { text: 'Back' }));

    boardUI.select = h('select', { class: 'nb-board-select', 'aria-label': 'Notebook' });
    boardUI.select.addEventListener('change', () => switchTo(boardUI.select.value));

    boardUI.newNbBtn = h('button', { class: 'btn', type: 'button', text: 'New', title: 'New notebook', onclick: newNotebook });
    boardUI.renameBtn = h('button', { class: 'btn', type: 'button', text: 'Rename', title: 'Rename notebook', onclick: renameNotebook });
    boardUI.deleteBtn = h('button', { class: 'btn danger', type: 'button', text: 'Delete', title: 'Delete notebook', onclick: deleteNotebook });

    boardUI.search = h('input', {
      class: 'nb-board-search', type: 'search', placeholder: 'Filter notes…', 'aria-label': 'Filter notes',
    });
    boardUI.search.addEventListener('input', () => {
      boardQuery = boardUI.search.value;
      renderBoard();
    });

    boardUI.sourceFilter = h('select', { class: 'nb-board-source', 'aria-label': 'Filter by source PDF' });
    boardUI.sourceFilter.addEventListener('change', () => {
      filter = boardUI.sourceFilter.value;
      render();
    });

    boardUI.colorBtns = [
      h('button', {
        class: 'nb-color-chip', type: 'button', 'data-c': '', 'aria-pressed': 'true', text: 'All',
        onclick: () => { boardColor = ''; renderBoard(); },
      }),
      ...COLORS.map(([c, label]) => h('button', {
        class: 'note-dot nb-color-dot', type: 'button', 'data-c': c, title: `Filter: ${label}`,
        'aria-label': `Filter by ${label}`, 'aria-pressed': 'false',
        onclick: () => { boardColor = boardColor === c ? '' : c; renderBoard(); },
      })),
    ];
    const colorFilters = h('div', { class: 'nb-color-filters', role: 'group', 'aria-label': 'Filter by color' }, ...boardUI.colorBtns);

    boardUI.expandAllBtn = h('button', {
      class: 'btn ghost', type: 'button', title: 'Open all visible cards',
      onclick: () => {
        for (const c of boardVisibleClips()) openCards.add(c.id);
        renderBoard();
      },
    }, icon('chevronDown'), h('span', { text: 'Open all' }));

    boardUI.collapseAllBtn = h('button', {
      class: 'btn ghost', type: 'button', title: 'Close all cards',
      onclick: () => {
        openCards.clear();
        renderBoard();
      },
    }, icon('chevronUp'), h('span', { text: 'Close all' }));

    boardUI.newNoteBtn = h('button', {
      class: 'btn primary', type: 'button', title: 'Add a new note card',
      onclick: () => addClip('', state.page, { openInBoard: true }),
    }, icon('plus'), h('span', { text: 'New note' }));

    boardUI.copyBtn = h('button', {
      class: 'btn ghost', type: 'button', title: 'Copy visible notes with references',
      onclick: () => copyAll(boardVisibleClips()),
    }, icon('copy'), h('span', { text: 'Copy' }));

    boardUI.exportBtn = h('button', {
      class: 'btn ghost', type: 'button', title: 'Download notebook as Markdown',
      onclick: exportMarkdown,
    }, icon('download'), h('span', { text: 'Export' }));

    boardUI.count = h('span', { class: 'nb-board-count' });

    const topRow = h('div', { class: 'nb-board-row' },
      backBtn, boardUI.select, boardUI.newNbBtn, boardUI.renameBtn, boardUI.deleteBtn,
      h('span', { class: 'spacer' }),
      boardUI.count, boardUI.copyBtn, boardUI.exportBtn, boardUI.newNoteBtn);

    const filterRowEl = h('div', { class: 'nb-board-row nb-board-filters' },
      boardUI.search, boardUI.sourceFilter, colorFilters,
      h('span', { class: 'spacer' }),
      boardUI.expandAllBtn, boardUI.collapseAllBtn);

    boardUI.bar = h('div', { class: 'nb-board-bar', role: 'toolbar', 'aria-label': 'Notebook board controls' }, topRow, filterRowEl);
    boardUI.empty = h('div', { class: 'nb-board-empty' });
    boardUI.grid = h('div', { class: 'nb-board-grid' });
    boardUI.scroll = h('div', { class: 'nb-board-scroll', tabindex: '-1' }, boardUI.empty, boardUI.grid);
    boardUI.root = h('section', { class: 'nb-board', id: 'nb-board', 'aria-label': 'Notebook board', hidden: '' }, boardUI.bar, boardUI.scroll);

    $('.main').append(boardUI.root);
    new ResizeObserver(syncBoardOverlay).observe($('#viewer'));
    window.addEventListener('resize', syncBoardOverlay);
  }

  function openBoard() {
    if (Reader.focus?.crop) Reader.focus.close?.();
    if (Reader.pomodoro?.isDashboardOpen?.()) Reader.pomodoro.closeDashboard();
    boardOpen = true;
    document.body.classList.add('notebook-open');
    boardUI.root.hidden = false;
    syncBoardOverlay();
    syncBoardButtons();
    renderBoard();
    boardUI.scroll.focus({ preventScroll: true });
  }

  function closeBoard() {
    if (!boardOpen) return;
    if (saveTimer) saveNow();
    boardOpen = false;
    boardUI.root.hidden = true;
    document.body.classList.remove('notebook-open');
    syncBoardButtons();
    $('#viewer')?.focus({ preventScroll: true });
  }

  function toggleBoard() {
    if (boardOpen) closeBoard();
    else openBoard();
  }

  function syncBoardButtons() {
    if (toolbarBoardBtn) {
      toolbarBoardBtn.classList.toggle('active', boardOpen);
      toolbarBoardBtn.setAttribute('aria-pressed', String(boardOpen));
      toolbarBoardBtn.title = boardOpen ? 'Close notebook board (Esc)' : 'Open notebook in main view';
    }
    if (openBoardBtn) {
      openBoardBtn.textContent = boardOpen ? 'Close main view' : 'Open in main view';
      openBoardBtn.setAttribute('aria-pressed', String(boardOpen));
    }
  }

  function boardCard(clip, visList) {
    const isOpen = openCards.has(clip.id);
    const label = clip.file ? `${clip.file}${clip.page ? ` · p. ${clip.page}` : ''}` : 'Note';
    const isDocOpen = Boolean(clip.hash) && state.doc?.hash === clip.hash;

    const toggleCard = () => {
      if (openCards.has(clip.id)) openCards.delete(clip.id);
      else openCards.add(clip.id);
      renderBoard();
      if (openCards.has(clip.id)) {
        const el = boardUI.grid.querySelector(`[data-clip-id="${CSS.escape(clip.id)}"]`);
        const ta = el?.querySelector('.nb-card-body');
        if (ta) fit(ta);
      }
    };

    const card = h('article', {
      class: `note nb-card${isOpen ? ' is-open' : ''}`,
      'data-color': clip.color,
      'data-clip-id': clip.id,
    });

    if (!isOpen) {
      const toggleBtn = h('button', {
        class: 'nb-card-toggle', type: 'button', title: 'Open card', 'aria-label': 'Open card', 'aria-expanded': 'false',
        onclick: (e) => { e.stopPropagation(); toggleCard(); },
      }, icon('chevronDown'));

      const head = h('div', { class: 'nb-card-head' },
        h('span', { class: 'nb-card-heading', dir: 'auto' },
          clip.emoji ? h('span', { class: 'nb-card-emoji', text: clip.emoji }) : '',
          clipHeading(clip)),
        toggleBtn);

      const preview = h('p', {
        class: 'nb-card-preview', dir: 'auto',
        text: clip.text.trim() || 'Empty note — click to open and write…',
      });

      const foot = h('div', { class: 'nb-card-foot' },
        h('span', { class: 'nb-card-src', dir: 'auto', text: label, title: label }),
        h('span', { class: 'nb-card-pill', text: 'Open' }));

      card.addEventListener('click', toggleCard);
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleCard(); }
      });
      card.append(head, preview, foot);
      return card;
    }

    const emojiInput = h('input', {
      class: 'nb-card-emoji-input', type: 'text', maxlength: '16',
      value: clip.emoji || '', placeholder: '📝', title: 'Type or paste any emoji (Win + .)', 'aria-label': 'Note emoji',
    });
    emojiInput.addEventListener('input', () => {
      clip.emoji = emojiInput.value.trim();
      saveSoon();
    });
    const emojiPickBtn = h('button', {
      class: 'nb-card-emoji-pick', type: 'button', title: 'Open emoji picker', 'aria-label': 'Open emoji picker',
      text: '▾',
      onclick: (e) => {
        e.stopPropagation();
        window.EmojiPicker?.open(emojiPickBtn, {
          value: clip.emoji,
          allowClear: !clip.anchor,
          onSelect: (em) => {
            clip.emoji = em;
            emojiInput.value = em;
            saveSoon();
          },
        });
      },
    });

    const titleInput = h('input', {
      class: 'nb-card-title', type: 'text', dir: 'auto',
      value: clip.title || '', placeholder: 'Card title (optional)…', 'aria-label': 'Card title',
    });
    titleInput.addEventListener('input', () => {
      clip.title = titleInput.value;
      saveSoon();
    });

    const closeBtn = h('button', {
      class: 'nb-card-toggle', type: 'button', title: 'Close card', 'aria-label': 'Close card', 'aria-expanded': 'true',
      onclick: toggleCard,
    }, icon('chevronUp'));

    const head = h('div', { class: 'nb-card-head nb-card-head-open' }, h('div', { class: 'nb-card-emoji-wrap' }, emojiInput, emojiPickBtn), titleInput, closeBtn);

    const refEl = clip.file
      ? h('button', {
        class: 'note-ref nb-card-ref', type: 'button', text: label, dir: 'auto',
        title: isDocOpen ? 'Jump to this page in the PDF' : `“${clip.file}” is not open right now`,
        onclick: () => {
          if (state.doc?.hash === clip.hash && clip.page) {
            closeBoard();
            Reader.goTo(clip.page);
          } else {
            Reader.toast(`Open “${clip.file}” to jump to this page.`);
          }
        },
      })
      : h('span', { class: 'note-ref nb-card-ref', text: label });

    const dots = COLORS.map(([c, cname]) => h('button', {
      class: 'note-dot', type: 'button', 'data-c': c, title: cname, 'aria-label': cname,
      'aria-pressed': String(c === clip.color),
      onclick: () => {
        clip.color = c;
        card.dataset.color = c;
        dots.forEach((d) => d.setAttribute('aria-pressed', String(d.dataset.c === c)));
        syncSidebarClip(clip);
        saveSoon();
      },
    }));

    const bar = h('div', { class: 'note-bar nb-card-bar' },
      h('button', { class: 'note-btn', type: 'button', text: '←', title: 'Move earlier', 'aria-label': 'Move earlier', onclick: () => move(clip, -1, visList) }),
      h('button', { class: 'note-btn', type: 'button', text: '→', title: 'Move later', 'aria-label': 'Move later', onclick: () => move(clip, 1, visList) }),
      h('span', { class: 'spacer' }),
      ...dots,
      h('button', {
        class: 'note-btn', type: 'button', text: 'Copy', title: 'Copy note with reference',
        onclick: () => navigator.clipboard.writeText(clipAsText(clip)).then(() => Reader.toast('Copied.')),
      }),
      h('button', {
        class: 'note-btn', type: 'button', text: 'Delete',
        onclick: () => removeClip(clip),
      }),
      h('button', {
        class: 'note-btn nb-card-close-text', type: 'button', text: 'Close', title: 'Collapse this card',
        onclick: toggleCard,
      }));

    const ta = h('textarea', {
      class: 'note-text nb-card-body', rows: '4', dir: 'auto',
      placeholder: 'Write your note…', 'aria-label': 'Note text',
    });
    ta.value = clip.text;
    ta.addEventListener('input', () => {
      clip.text = ta.value;
      fit(ta);
      syncSidebarClip(clip);
      saveSoon();
    });

    card.append(head, refEl, bar, ta);
    return card;
  }

  function renderBoard() {
    if (!boardOpen || !boardUI.root) return;
    const has = Boolean(nb);
    for (const b of [boardUI.renameBtn, boardUI.deleteBtn, boardUI.newNoteBtn, boardUI.copyBtn, boardUI.exportBtn, boardUI.expandAllBtn, boardUI.collapseAllBtn]) {
      b.disabled = !has;
    }

    boardUI.select.replaceChildren(...notebooks.map((n) => h('option', { value: n.id, text: n.name })));
    if (has) boardUI.select.value = nb.id;

    const sources = new Map();
    for (const c of nb?.clips ?? []) if (c.file) sources.set(srcKey(c), c.file);
    boardUI.sourceFilter.hidden = sources.size < 2;
    boardUI.sourceFilter.replaceChildren(
      h('option', { value: '', text: 'All files' }),
      ...[...sources].map(([key, file]) => h('option', { value: key, text: file })),
    );
    boardUI.sourceFilter.value = filter;

    boardUI.colorBtns.forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.c === boardColor));
    });

    const vis = boardVisibleClips();
    const total = nb?.clips.length ?? 0;
    const openCount = vis.filter((c) => openCards.has(c.id)).length;
    boardUI.count.textContent = has
      ? (vis.length === total
        ? `${total} ${total === 1 ? 'card' : 'cards'}${openCount ? ` · ${openCount} open` : ''}`
        : `${vis.length} of ${total} cards`)
      : '';

    boardUI.grid.replaceChildren(...vis.map((c) => boardCard(c, vis)));

    if (!has) {
      boardUI.empty.hidden = false;
      boardUI.empty.replaceChildren(h('p', { class: 'hint', text: 'Loading notebook…' }));
    } else if (!total) {
      boardUI.empty.hidden = false;
      boardUI.empty.replaceChildren(
        h('h2', { text: nb.name }),
        h('p', { class: 'hint', text: 'No notes in this notebook yet. Right-click anywhere on a PDF page to add a pinned note, select text and choose “Add to notebook”, or create a note card below.' }),
        h('button', {
          class: 'btn primary', type: 'button', text: 'Create first note card',
          onclick: () => addClip('', state.page, { openInBoard: true }),
        }));
    } else if (!vis.length) {
      boardUI.empty.hidden = false;
      boardUI.empty.replaceChildren(
        h('p', { class: 'hint', text: 'No note cards match your current filter.' }),
        h('button', {
          class: 'btn', type: 'button', text: 'Clear filters',
          onclick: () => {
            boardQuery = '';
            boardColor = '';
            filter = '';
            boardUI.search.value = '';
            render();
          },
        }));
    } else {
      boardUI.empty.hidden = true;
      boardUI.empty.replaceChildren();
    }

    requestAnimationFrame(() => {
      boardUI.grid.querySelectorAll('textarea').forEach(fit);
    });
  }

  Reader.notebook = {
    add: addClip,
    openBoard,
    closeBoard,
    toggleBoard,
    isBoardOpen: () => boardOpen,
    refreshPins: loadDocPins,
  };

  Reader.addContextAction({
    id: 'add-to-notebook',
    label: 'Add to notebook',
    when: (info) => Boolean(info?.hasSelection),
    async run({ text, page }) {
      const clip = await addClip(text, page);
      if (clip) Reader.toast(`Added to “${nb.name}” (${nb.clips.length})`);
    },
  });

  Reader.addContextAction({
    id: 'doc-pin-note',
    label: 'Add note here…',
    when: (info) => Boolean(info?.anchor && state.doc),
    run({ page, anchor, text }) {
      openPinNoteModal({ page, anchor, initialText: text });
    },
  });

  // ---------------------------------------------------------------- Sidebar UI
  function fit(ta) {
    if (!ta.offsetParent) return;
    ta.style.height = 'auto';
    ta.style.height = `${ta.scrollHeight}px`;
  }
  const fitAll = () => listEl?.querySelectorAll('textarea').forEach(fit);

  function clipCard(clip) {
    const ta = h('textarea', { class: 'note-text', rows: '2', dir: 'auto', placeholder: 'Note…', 'aria-label': 'Clip text' });
    ta.value = clip.text;
    ta.addEventListener('input', () => {
      clip.text = ta.value;
      fit(ta);
      syncBoardClip(clip);
      saveSoon();
    });

    const card = h('article', { class: 'note', 'data-color': clip.color, 'data-clip-id': clip.id });

    const dots = COLORS.map(([c, label]) => h('button', {
      class: 'note-dot', type: 'button', 'data-c': c, title: label, 'aria-label': label,
      'aria-pressed': String(c === clip.color),
      onclick: () => {
        clip.color = c;
        card.dataset.color = c;
        dots.forEach((d) => d.setAttribute('aria-pressed', String(d.dataset.c === c)));
        syncBoardClip(clip);
        saveSoon();
      },
    }));

    const label = clip.file ? `${clip.file}${clip.page ? ` · page ${clip.page}` : ''}` : 'Note';
    const isOpen = Boolean(clip.hash) && state.doc?.hash === clip.hash;
    const ref = clip.file
      ? h('button', {
        class: 'note-ref', type: 'button', text: label, dir: 'auto',
        title: isOpen ? 'Go to this page' : `“${clip.file}” is not open right now`,
        onclick: () => {
          if (state.doc?.hash === clip.hash && clip.page) {
            if (boardOpen) closeBoard();
            Reader.goTo(clip.page);
          } else {
            Reader.toast(`Open “${clip.file}” to jump to this page.`);
          }
        },
      })
      : h('span', { class: 'note-ref', text: label });

    const headerRow = (clip.emoji || (clip.title || '').trim())
      ? h('div', { class: 'note-header-row' },
        clip.emoji ? h('span', { class: 'note-header-emoji', text: clip.emoji }) : '',
        (clip.title || '').trim() ? h('span', { class: 'note-header-title', dir: 'auto', text: clip.title.trim() }) : '')
      : '';

    card.append(
      headerRow,
      ref,
      h('div', { class: 'note-bar' },
        h('button', { class: 'note-btn', type: 'button', text: '↑', title: 'Move up', 'aria-label': 'Move up', onclick: () => move(clip, -1) }),
        h('button', { class: 'note-btn', type: 'button', text: '↓', title: 'Move down', 'aria-label': 'Move down', onclick: () => move(clip, 1) }),
        h('span', { class: 'spacer' }),
        ...dots,
        h('button', {
          class: 'note-btn', type: 'button', text: 'Copy', title: 'Copy the text with its reference',
          onclick: () => navigator.clipboard.writeText(clipAsText(clip)).then(() => Reader.toast('Copied.')),
        }),
        h('button', {
          class: 'note-btn', type: 'button', text: 'Delete',
          onclick: () => removeClip(clip),
        })),
      ta);
    return card;
  }

  function render() {
    if (!panel) return;
    const has = Boolean(nb);
    for (const b of [renameBtn, deleteBtn, newClipBtn, copyAllBtn, exportBtn, openBoardBtn]) b.disabled = !has;

    selectEl.replaceChildren(...notebooks.map((n) => h('option', { value: n.id, text: n.name })));
    if (has) selectEl.value = nb.id;

    const sources = new Map();
    for (const c of nb?.clips ?? []) if (c.file) sources.set(srcKey(c), c.file);
    if (filter && !sources.has(filter)) filter = '';
    filterRow.hidden = sources.size < 2;
    filterEl.replaceChildren(h('option', { value: '', text: 'All files' }),
      ...[...sources].map(([key, file]) => h('option', { value: key, text: file })));
    filterEl.value = filter;

    const vis = visibleClips();
    hintEl.textContent = !has
      ? 'Loading the notebook…'
      : nb.clips.length ? ''
        : 'Right-click anywhere on a PDF page (“Add note here…”) or select text (“Add to notebook”). Notes stay here across files and keep their source PDF & page.';
    listEl.replaceChildren(...vis.map(clipCard));
    Reader.setTabTitle(TAB_ID, nb?.clips.length ? `${TAB_TITLE} (${nb.clips.length})` : TAB_TITLE);
    fitAll();
    if (boardOpen) renderBoard();
  }

  Reader.addTab({
    id: TAB_ID,
    title: TAB_TITLE,
    init(p) {
      panel = p;
      selectEl = h('select', { class: 'nb-select', 'aria-label': 'Notebook' });
      selectEl.addEventListener('change', () => switchTo(selectEl.value));
      renameBtn = h('button', { class: 'btn', type: 'button', text: 'Rename', title: 'Rename the notebook', onclick: renameNotebook });
      deleteBtn = h('button', { class: 'btn', type: 'button', text: 'Delete', title: 'Delete the notebook', onclick: deleteNotebook });
      const newNbBtn = h('button', { class: 'btn', type: 'button', text: 'New', title: 'New notebook', onclick: newNotebook });

      openBoardBtn = h('button', {
        class: 'btn primary nb-open-board-btn', type: 'button', text: 'Open in main view',
        title: 'Open this notebook in the main window as expandable note cards',
        onclick: toggleBoard,
      });
      newClipBtn = h('button', { class: 'btn', type: 'button', text: 'New note', onclick: () => addClip('', state.page, { focus: true }) });
      copyAllBtn = h('button', { class: 'btn', type: 'button', text: 'Copy all', title: 'Copy all clips with their references, in order', onclick: () => copyAll() });
      exportBtn = h('button', { class: 'btn', type: 'button', text: 'Download Markdown', title: 'Save the notebook as a .md file', onclick: exportMarkdown });

      filterEl = h('select', { 'aria-label': 'Filter by file' });
      filterEl.addEventListener('change', () => { filter = filterEl.value; render(); });
      filterRow = h('div', { class: 'nb-row' }, filterEl);
      filterRow.hidden = true;

      hintEl = h('p', { class: 'hint' });
      listEl = h('div', { class: 'notes-list' });
      panel.append(
        h('div', { class: 'nb-row' }, openBoardBtn),
        h('div', { class: 'nb-row' }, selectEl, newNbBtn, renameBtn, deleteBtn),
        h('div', { class: 'nb-row' }, newClipBtn, copyAllBtn, exportBtn),
        filterRow, hintEl, listEl);
      new ResizeObserver(fitAll).observe(panel);
      render();
    },
    onShow() { render(); },
  });

  // Toolbar shortcut button to open/close the Notebook Board anytime
  toolbarBoardBtn = h('button', {
    class: 'icon-btn', id: 'btn-notebook-board', type: 'button',
    title: 'Open notebook in main view', 'aria-label': 'Open notebook in main view', 'aria-pressed': 'false',
    onclick: toggleBoard,
  }, icon('board'));
  ($('#btn-crop') || $('#btn-theme'))?.before(toolbarBoardBtn);

  // Escape closes the Notebook Board when no context menu or modal dialog is open
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !boardOpen) return;
    if (document.querySelector('.ctx-menu') || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    closeBoard();
  });

  Reader.on('doc:open', () => { render(); loadDocPins(); });
  Reader.on('doc:close', () => { render(); loadDocPins(); });
  Reader.on('zoom:change', () => renderDocPins());

  buildBoard();
  ready = boot();
})();
