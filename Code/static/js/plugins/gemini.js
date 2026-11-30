/* Gemini plugin: chat about the cropped region, inside the note panel.
 *
 *  - Enter your API key in Settings (the settings icon at the top of the page); it is stored only on this computer.
 *  - Inside the focus view, the "Gemini" tab sits next to "Note": pick a model and ask about that region or request a summary.
 *  - With "Image" and "Text" you choose what is sent to Google (default: both).
 *  - Each crop's chat is saved with the crop (crop.chat). Answers can be appended to the note with one click.
 *  - Python half: plugins/gemini.py
 */
(() => {
  if (!Reader.focus) return;                        // depends on the crops plugin
  const { h, api } = Reader;
  const icon = Reader.icon;

  const LS_MODEL = 'pdfreader:gemini-model';
  const LS_CTX = 'pdfreader:gemini-ctx';
  const LS_ACCOUNT = 'pdfreader:gemini-account';
  const JSON_HEADERS = { 'Content-Type': 'application/json' };
  const QUICK = [
    ['Summarize', 'Summarize this section in a few clear sentences.'],
    ['Explain simply', 'Explain this section in simple terms, as if to a newcomer.'],
    ['Key points', 'List the key points of this section as short bullets.'],
  ];

  const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

  let cfg = { has_key: false, accounts: [], active_account: '' };
  let models = [];
  let ctxOpts = { image: true, text: true };
  try { ctxOpts = { ...ctxOpts, ...JSON.parse(lsGet(LS_CTX) ?? '{}') }; } catch { /* ignore */ }
  let streaming = null;                             // AbortController AbortController of the current request
  let ready = null;                                 // promise for loading settings and models
  const ui = {};

  // ================================================================ Markdown (safe, no innerHTML)
  function inline(text, parent) {
    const re = /`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*?)\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.append(text.slice(last, m.index));
      if (m[1] !== undefined) parent.append(h('code', { text: m[1] }));
      else if (m[2] !== undefined || m[3] !== undefined) parent.append(h('strong', { text: m[2] ?? m[3] }));
      else if (m[4] !== undefined) parent.append(h('em', { text: m[4] }));
      else parent.append(h('a', { href: m[6], target: '_blank', rel: 'noopener noreferrer', text: m[5] }));
      last = re.lastIndex;
    }
    if (last < text.length) parent.append(text.slice(last));
  }

  const blockStart = (l) => /^```|^#{1,4}\s|^\s*([-*+]|\d+[.)])\s+|^\s*>|^\s*\|/.test(l);

  function renderMarkdown(src) {
    const root = h('div', { class: 'md' });
    const lines = src.replace(/\r\n?/g, '\n').split('\n');
    const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      let m;

      if (/^```/.test(line.trim())) {                                     // code block
        const buf = [];
        for (i++; i < lines.length && !/^```\s*$/.test(lines[i].trim()); i++) buf.push(lines[i]);
        i++;
        root.append(h('pre', {}, h('code', { text: buf.join('\n') })));
      } else if ((m = /^(#{1,4})\s+(.*)$/.exec(line))) {                  // heading
        const el = h(`h${m[1].length}`, { dir: 'auto' });
        inline(m[2], el);
        root.append(el);
        i++;
      } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {               // horizontal rule
        root.append(h('hr'));
        i++;
      } else if (/^\s*\|/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? '')) {   // table
        const head = cells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
        const th = h('tr', {}, ...head.map((c) => { const el = h('th', { dir: 'auto' }); inline(c, el); return el; }));
        const trs = rows.map((r) => h('tr', {}, ...r.map((c) => { const el = h('td', { dir: 'auto' }); inline(c, el); return el; })));
        root.append(h('div', { class: 'tbl' }, h('table', {}, h('thead', {}, th), h('tbody', {}, ...trs))));
      } else if (/^\s*>/.test(line)) {                                    // blockquote
        const buf = [];
        for (; i < lines.length && /^\s*>/.test(lines[i]); i++) buf.push(lines[i].replace(/^\s*>\s?/, ''));
        const el = h('blockquote', { dir: 'auto' });
        inline(buf.join('\n'), el);
        root.append(el);
      } else if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {                   // list (nested lists are flattened)
        const ordered = /^\s*\d/.test(line);
        const list = h(ordered ? 'ol' : 'ul', { dir: 'auto' });
        let li = null;
        for (; i < lines.length; i++) {
          const l = lines[i];
          const item = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(l);
          if (item) { li = h('li', { dir: 'auto' }); inline(item[1], li); list.append(li); }
          else if (li && l.trim() && /^\s+/.test(l) && !blockStart(l)) { const s = h('span'); inline(l.trim(), s); li.append(' ', s); }
          else break;
        }
        root.append(list);
      } else {                                                            // paragraph
        const buf = [];
        for (; i < lines.length && lines[i].trim() && (buf.length === 0 || !blockStart(lines[i])); i++) buf.push(lines[i]);
        const el = h('p', { dir: 'auto' });
        inline(buf.join('\n'), el);
        root.append(el);
      }
    }
    return root;
  }

  // ================================================================ Settings (API key)
  async function refreshCfg() {
    try {
      cfg = await api('/api/gemini/settings');
      if (ui.account) {
        const accounts = cfg.accounts || [];
        ui.account.replaceChildren(...accounts.map(a => h('option', { value: a.name, text: a.name })));
        const wanted = lsGet(LS_ACCOUNT) || cfg.active_account;
        if (wanted && accounts.some(a => a.name === wanted)) ui.account.value = wanted;
        else if (accounts[0]) ui.account.value = accounts[0].name;
      }
    } catch { /* server unreachable */ }
  }

  async function loadModels() {
    try {
      const res = await api(`/api/gemini/models?account=${encodeURIComponent(ui.account?.value || lsGet(LS_ACCOUNT) || '')}`);
      models = res.models;
      if (res.error && cfg.has_key) Reader.toast(`Couldn't load the model list: ${res.error}`);
    } catch { /* ignore */ }
    renderModels();
  }

  function renderModels() {
    if (!ui.model) return;
    const saved = lsGet(LS_MODEL);
    const pick = models.find((m) => m.id === saved)
      ?? models.find((m) => /flash/.test(m.id) && !/lite/.test(m.id)) ?? models[0];
    ui.model.replaceChildren(...models.map((m) => h('option', { value: m.id, text: m.label, title: m.id })));
    if (pick) ui.model.value = pick.id;
  }

  Reader.addSettingsSection({
    id: 'gemini', title: 'Gemini accounts',
    build(el) {
      const name = h('input', { type: 'text', placeholder: 'Account name (e.g. Personal)', 'aria-label': 'Account name' });
      const input = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'Paste Gemini API key', 'aria-label': 'Gemini API key' });
      const status = h('p', { class: 'set-status', role: 'status' });
      const list = h('div', { class: 'set-row' });
      const say = (text, kind = '') => { status.textContent = text; status.dataset.kind = kind; };
      const save = h('button', { class: 'btn primary', type: 'button', text: 'Add / Update account' });
      const remove = h('button', { class: 'btn danger', type: 'button', text: 'Remove selected account' });
      async function refreshAccounts() {
        await refreshCfg();
        list.replaceChildren(...(cfg.accounts || []).map(a => h('div', { class: 'set-row' },
          h('span', { text: `${a.name} (${a.key_hint})` }),
          h('button', { class: 'btn ghost', type: 'button', text: 'Use', onclick: async () => {
            await api('/api/gemini/settings', { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ active_account: a.name }) });
            lsSet(LS_ACCOUNT, a.name); await refreshCfg(); await loadModels(); say(`${a.name} is active.`, 'ok');
          } }))));
      }
      save.addEventListener('click', async () => {
        if (!name.value.trim() || !input.value.trim()) { say('Enter an account name and API key.', 'error'); return; }
        save.disabled = true;
        try {
          await api('/api/gemini/settings', { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ name: name.value.trim(), api_key: input.value.trim() }) });
          lsSet(LS_ACCOUNT, name.value.trim()); input.value = ''; await refreshAccounts(); await loadModels();
          say('Gemini account saved.', 'ok');
        } catch (err) { say(err.message, 'error'); } finally { save.disabled = false; }
      });
      remove.addEventListener('click', async () => {
        const account = ui.account?.value || lsGet(LS_ACCOUNT) || cfg.active_account;
        if (!account || !await Reader.confirm(`Remove Gemini account “${account}”?`, { title: 'Remove account', confirmText: 'Remove', danger: true })) return;
        try { await api(`/api/gemini/settings/${encodeURIComponent(account)}`, { method: 'DELETE' }); lsSet(LS_ACCOUNT, ''); await refreshAccounts(); await loadModels(); say('Account removed.'); }
        catch (err) { say(err.message, 'error'); }
      });
      el.refreshNow = refreshAccounts;
      el.append(h('p', {}, 'Add multiple Gemini API keys with separate names. Keys remain on this computer and are never sent to the browser. Select an account in the chat toolbar.'),
        h('div', { class: 'set-row' }, name), h('div', { class: 'set-row' }, input),
        h('div', { class: 'set-actions' }, save, remove,
          h('a', { class: 'btn ghost', href: 'https://aistudio.google.com/apikey', target: '_blank', rel: 'noopener noreferrer', text: 'Get a key' })), list, status);
    },
    onOpen(el) { el.refreshNow?.(); },
  });

  // ================================================================ Chat tab
  const crop = () => Reader.focus.crop;

  function fit(ta) { if (!ta.offsetParent) return; ta.style.height = 'auto'; ta.style.height = `${Math.min(120, ta.scrollHeight)}px`; }

  function nearBottom() { return ui.log.scrollHeight - ui.log.scrollTop - ui.log.clientHeight < 90; }
  function toBottom() { ui.log.scrollTop = ui.log.scrollHeight; }

  function msgEl(m, { live = false } = {}) {
    const body = h('div', { class: 'gm-body', dir: 'auto' });
    if (m.r === 'user') body.textContent = m.t;
    else if (m.t) body.append(renderMarkdown(m.t));
    else if (live) body.append(h('span', { class: 'gm-thinking', 'aria-label': 'Gemini is thinking' }, h('i'), h('i'), h('i')));
    const el = h('div', { class: `gm-msg ${m.r}` }, body);
    if (m.r === 'model' && !live) {
      el.append(h('div', { class: 'gm-meta' },
        h('span', { text: m.m ?? 'Gemini', style: 'margin-inline-end:8px' }),
        h('button', {
          class: 'btn ghost', type: 'button', title: 'Copy this answer',
          onclick: () => navigator.clipboard.writeText(m.t).then(() => Reader.toast('Copied.')).catch(() => Reader.toast('Could not copy.')),
        }, icon('copy'), h('span', { text: 'Copy' })),
        h('button', {
          class: 'btn ghost', type: 'button', title: 'Append this answer to the crop note',
          onclick: () => { Reader.focus.appendNote(m.t); Reader.toast('Added to the note.'); },
        }, icon('note'), h('span', { text: 'Add to note' }))));
    }
    return el;
  }

  function renderLog() {
    if (!ui.log) return;
    const c = crop();
    const msgs = c?.chat ?? [];
    ui.form.hidden = ui.quick.hidden = !cfg.has_key;
    ui.bar.hidden = !cfg.has_key;
    if (!cfg.has_key) {
      ui.log.replaceChildren(h('div', { class: 'gm-empty' },
        h('p', { text: 'Add your Gemini API key to ask questions about this section or get a summary.' }),
        h('button', { class: 'btn primary', type: 'button', text: 'Add API key', onclick: () => Reader.openSettings('gemini') })));
      return;
    }
    if (!msgs.length) {
      ui.log.replaceChildren(h('div', { class: 'gm-empty' },
        h('p', { text: 'Ask anything about this section, or start with a quick action below.' })));
      return;
    }
    ui.log.replaceChildren(...msgs.map((m) => msgEl(m)));
    toBottom();
  }

  function setBusy(on) {
    ui.send.replaceChildren(icon(on ? 'stop' : 'send'));
    ui.send.title = on ? 'Stop' : 'Send (Enter)';
    ui.send.setAttribute('aria-label', on ? 'Stop' : 'Send');
    for (const b of ui.quick.children) b.disabled = on;
    ui.clear.disabled = on;
  }

  async function readSSE(res, onEvent) {
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        for (const line of chunk.split('\n')) {
          if (!line.startsWith('data:')) continue;
          let ev;
          try { ev = JSON.parse(line.slice(5)); } catch { continue; }
          onEvent(ev);
        }
      }
    }
  }

  async function send(raw) {
    const c = crop();
    const text = raw.trim();
    if (!c || !text || streaming) return;
    if (!cfg.has_key) { Reader.openSettings('gemini'); return; }
    if (!ctxOpts.image && !ctxOpts.text) { Reader.toast('Turn on Image or Text so Gemini can see the section.'); return; }

    const model = ui.model.value;
    c.chat ||= [];
    const history = c.chat.map((m) => ({ role: m.r, text: m.t }));
    history.push({ role: 'user', text });
    const userMsg = { r: 'user', t: text };
    c.chat.push(userMsg);
    Reader.focus.touch();
    ui.input.value = '';
    fit(ui.input);
    renderLog();

    const ctrl = streaming = new AbortController();
    setBusy(true);
    const live = msgEl({ r: 'model', t: '' }, { live: true });
    ui.log.append(live);
    toBottom();

    let acc = '', failure = '';
    try {
      const res = await fetch('/api/gemini/chat', {
        method: 'POST', headers: JSON_HEADERS, signal: ctrl.signal,
        body: JSON.stringify({
          model, account: ui.account.value, messages: history, doc_id: Reader.focus.docId, page: c.page, rect: c.rect,
          image: ctxOpts.image, text: ctxOpts.text,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || res.statusText);
      }
      await readSSE(res, (ev) => {
        if (ev.error) throw new Error(ev.error);
        if (!ev.t) return;
        acc += ev.t;
        const stick = nearBottom();
        live.firstChild.replaceChildren(renderMarkdown(acc));
        if (stick) toBottom();
      });
      if (!acc) failure = 'Gemini returned an empty answer. Try rephrasing, or pick another model.';
    } catch (err) {
      if (err.name !== 'AbortError') failure = err.message;
    }

    streaming = null;
    setBusy(false);
    if (crop() !== c) return;                                   // crop closed or changed; nothing is saved

    if (acc) c.chat.push({ r: 'model', t: acc, m: model });
    else {                                                      // no answer came back: restore the user message so it can be resent
      c.chat.splice(c.chat.indexOf(userMsg), 1);
      ui.input.value = text;
      fit(ui.input);
    }
    Reader.focus.touch();
    renderLog();
    if (failure) {
      ui.log.append(h('div', { class: 'gm-msg model error' }, h('div', { class: 'gm-body', text: failure, role: 'alert' })));
      toBottom();
    }
  }

  function buildPane(pane) {
    pane.classList.add('gm');

    ui.account = h('select', { class: 'gm-model', 'aria-label': 'Gemini account', title: 'Gemini account' });
    ui.account.addEventListener('change', async () => { lsSet(LS_ACCOUNT, ui.account.value); await loadModels(); });
    ui.model = h('select', { class: 'gm-model', 'aria-label': 'Gemini model', title: 'Gemini model' }, h('option', { text: 'Loading models…' }));
    ui.model.addEventListener('change', () => lsSet(LS_MODEL, ui.model.value));

    const toggle = (key, label, title) => {
      const b = h('button', { class: 'gm-chip', type: 'button', title, 'aria-pressed': String(ctxOpts[key]) }, icon(key === 'image' ? 'image' : 'textlines'), h('span', { text: label }));
      b.addEventListener('click', () => {
        ctxOpts[key] = !ctxOpts[key];
        b.setAttribute('aria-pressed', String(ctxOpts[key]));
        lsSet(LS_CTX, JSON.stringify(ctxOpts));
      });
      return b;
    };
    ui.clear = h('button', { class: 'btn ghost', type: 'button', title: 'Clear this chat' }, icon('trash'), h('span', { text: 'Clear' }));
    ui.clear.addEventListener('click', async () => {
      const c = crop();
      if (!c?.chat?.length || !await Reader.confirm('Clear the Gemini chat for this crop?', { title: 'Clear chat', confirmText: 'Clear', danger: true })) return;
      c.chat = [];
      Reader.focus.touch();
      renderLog();
    });
    ui.bar = h('div', { class: 'gm-bar' }, ui.account, ui.model,
      toggle('image', 'Image', 'Send the section as an image (best for figures, formulas and scans)'),
      toggle('text', 'Text', 'Send the extracted text of the section'),
      h('span', { class: 'spacer' }), ui.clear);

    ui.log = h('div', { class: 'gm-log', 'aria-live': 'polite' });
    ui.quick = h('div', { class: 'gm-quick' }, ...QUICK.map(([label, prompt]) =>
      h('button', { class: 'gm-chip', type: 'button', text: label, onclick: () => send(prompt) })));

    ui.input = h('textarea', { class: 'gm-input', rows: '1', dir: 'auto', placeholder: 'Ask Gemini about this section…', 'aria-label': 'Message to Gemini' });
    ui.input.addEventListener('input', () => fit(ui.input));
    ui.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ui.send.click(); }
    });
    ui.send = h('button', { class: 'icon-btn gm-send', type: 'button' }, icon('send'));
    ui.send.title = 'Send (Enter)';
    ui.send.setAttribute('aria-label', 'Send');
    ui.send.addEventListener('click', () => {
      if (streaming) streaming.abort(); else send(ui.input.value);
    });
    ui.form = h('div', { class: 'gm-form' }, ui.input, ui.send);

    pane.append(ui.bar, ui.log, ui.quick, ui.form);
  }

  Reader.focus.addPane({
    id: 'gemini', title: 'Gemini', iconName: 'sparkles',
    init: buildPane,
    async onShow() {
      ready ??= Promise.all([refreshCfg(), loadModels()]);
      await ready;
      await refreshCfg();                                       // may have changed in Settings
      renderLog();
    },
  });

  Reader.on('focus:open', () => { renderLog(); });
  Reader.on('focus:close', () => { streaming?.abort(); });

  // selected text inside a crop → right-click → "Ask Gemini…"
  Reader.addContextAction({
    id: 'ask-gemini',
    label: 'Ask Gemini about this…',
    when: (info) => Boolean(info?.hasSelection && Reader.focus.crop),
    run({ text }) {
      Reader.focus.showPane('gemini');
      ui.input.value = `About this passage: “${text.slice(0, 600)}”\n\n`;
      fit(ui.input);
      ui.input.focus();
      ui.input.setSelectionRange(ui.input.value.length, ui.input.value.length);
    },
  });
})();
