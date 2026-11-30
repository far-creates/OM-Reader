/* Full-document Gemini chat. Conversation history is stored per PDF hash in SQLite. */
(() => {
  const { h, api, state } = Reader;
  const KEY_ACCOUNT = 'pdfreader:gemini-account';
  const KEY_MODEL = 'pdfreader:gemini-model';
  let messages = [];
  let loadedHash = '';
  let busy = false;
  const panelUI = {};
  let activeRange = { from: 1, to: 1 };
  const rangeKey = () => `pdfreader:range:${state.doc?.hash || 'none'}`;

  function renderMessage(m) {
    const body = h('div', { class: 'gm-body', dir: 'auto' });
    body.textContent = m.text || '';
    body.style.whiteSpace = 'pre-wrap';
    const el = h('div', { class: `gm-msg ${m.role === 'user' ? 'user' : 'model'}` }, body);
    if (m.role === 'model') {
      const refs = [...new Set([...(m.text || '').matchAll(/\[p\.\s*(\d+)\]/gi)].map(x => Number(x[1])).filter(n => n > 0 && n <= (state.doc?.page_count || 0)))];
      if (refs.length) {
        const bar = h('div', { class: 'gm-meta' });
        for (const page of refs) bar.append(h('button', { class: 'btn ghost', type: 'button', text: `Open page ${page}`, onclick: () => Reader.goTo(page) }));
        el.append(bar);
      }
    }
    return el;
  }

  async function loadHistory() {
    const doc = state.doc;
    if (!doc) return;
    if (loadedHash === doc.hash) return;
    loadedHash = doc.hash;
    messages = [];
    try { ({ messages } = await api(`/api/gemini/document-chat/${doc.hash}`)); }
    catch (err) { Reader.toast(err.message); }
    render();
  }

  async function saveHistory() {
    if (!state.doc) return;
    try { await api(`/api/gemini/document-chat/${state.doc.hash}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages }) }); }
    catch (err) { Reader.toast(`Could not save chat: ${err.message}`); }
  }

  function render() {
    if (!panelUI.log) return;
    panelUI.log.replaceChildren(...messages.map(renderMessage));
    if (!messages.length) panelUI.log.append(h('div', { class: 'gm-empty', text: 'Ask a question about the whole PDF. Answers should include page references such as [p. 12].' }));
    panelUI.log.scrollTop = panelUI.log.scrollHeight;
  }

  async function models() {
    try {
      const account = panelUI.account.value;
      const data = await api(`/api/gemini/models?account=${encodeURIComponent(account)}`);
      panelUI.model.replaceChildren(...data.models.map(m => h('option', { value: m.id, text: m.label })));
      const saved = localStorage.getItem(KEY_MODEL);
      if (saved && data.models.some(m => m.id === saved)) panelUI.model.value = saved;
    } catch (err) { Reader.toast(err.message); }
  }

  async function accounts() {
    try {
      const data = await api('/api/gemini/settings');
      panelUI.account.replaceChildren(...(data.accounts || []).map(a => h('option', { value: a.name, text: a.name })));
      const saved = localStorage.getItem(KEY_ACCOUNT) || data.active_account;
      if (saved && [...panelUI.account.options].some(o => o.value === saved)) panelUI.account.value = saved;
      if (panelUI.account.options.length) await models();
    } catch (err) { Reader.toast(err.message); }
  }

  async function readSSE(response, onText) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let pos;
      while ((pos = buffer.indexOf('\n\n')) >= 0) {
        const chunk = buffer.slice(0, pos); buffer = buffer.slice(pos + 2);
        for (const line of chunk.split('\n')) {
          if (!line.startsWith('data:')) continue;
          let event; try { event = JSON.parse(line.slice(5)); } catch { continue; }
          if (event.error) throw new Error(event.error);
          if (event.t) onText(event.t);
        }
      }
    }
  }

  async function send(text) {
    text = text.trim();
    if (!text || busy || !state.doc) return;
    if (!panelUI.account.value) { Reader.openSettings('gemini'); return; }
    const model = panelUI.model.value;
    messages.push({ role: 'user', text });
    panelUI.input.value = '';
    render();
    busy = true; panelUI.send.disabled = true;
    const answer = { role: 'model', text: '', model };
    messages.push(answer); render();
    try {
      const response = await fetch('/api/gemini/document-chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ doc_id: state.doc.id, account: panelUI.account.value, model, page_from: activeRange.from, page_to: activeRange.to, messages: messages.slice(0, -1).map(m => ({ role: m.role, text: m.text })) }),
      });
      if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.error || response.statusText); }
      await readSSE(response, chunk => { answer.text += chunk; render(); });
      if (!answer.text) throw new Error('Gemini returned an empty answer.');
      await saveHistory();
    } catch (err) {
      messages.pop();
      Reader.toast(err.message);
    } finally { busy = false; panelUI.send.disabled = false; render(); }
  }

  Reader.addTab({
    id: 'document-chat', title: 'AI Chat',
    init(panel) {
      panel.classList.add('gm');
      panelUI.account = h('select', { class: 'gm-model', 'aria-label': 'Gemini account' });
      panelUI.account.addEventListener('change', () => { localStorage.setItem(KEY_ACCOUNT, panelUI.account.value); models(); });
      panelUI.model = h('select', { class: 'gm-model', 'aria-label': 'Gemini model' });
      panelUI.model.addEventListener('change', () => localStorage.setItem(KEY_MODEL, panelUI.model.value));
      const settings = h('button', { class: 'btn ghost', type: 'button', text: 'API settings', onclick: () => Reader.openSettings('gemini') });
      const clear = h('button', { class: 'btn ghost', type: 'button', text: 'Clear chat', onclick: async () => { if (await Reader.confirm('Clear this document chat?', { title: 'Clear chat', confirmText: 'Clear', danger: true })) { messages = []; render(); await saveHistory(); } } });
      const rangeLabel = h('span', { class: 'gm-range-label', text: 'Pages' });
      panelUI.from = h('input', { class: 'gm-page-range', type: 'number', min: '1', value: '1', title: 'First page', 'aria-label': 'First page' });
      panelUI.to = h('input', { class: 'gm-page-range', type: 'number', min: '1', value: '1', title: 'Last page', 'aria-label': 'Last page' });
      const applyRange = h('button', { class: 'btn ghost', type: 'button', text: 'Apply range', onclick: () => {
        const from = Number(panelUI.from.value), to = Number(panelUI.to.value), count = state.doc?.page_count || 1;
        if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > count) { Reader.toast(`Enter a range between 1 and ${count}.`); return; }
        activeRange = { from, to }; localStorage.setItem(rangeKey(), JSON.stringify(activeRange));
        Reader.toast(`AI scope set to pages ${from}–${to}.`);
      }});
      panelUI.log = h('div', { class: 'gm-log', 'aria-live': 'polite' });
      panelUI.input = h('textarea', { class: 'gm-input', rows: '2', dir: 'auto', placeholder: 'Ask about the selected pages…' });
      panelUI.input.addEventListener('input', () => { panelUI.input.style.height = 'auto'; panelUI.input.style.height = `${Math.min(panelUI.input.scrollHeight, 112)}px`; });
      panelUI.send = h('button', { class: 'btn primary', type: 'button', text: 'Send', onclick: () => send(panelUI.input.value) });
      panelUI.input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(panelUI.input.value); } });
      const bar = h('div', { class: 'gm-bar gm-document-toolbar' }, panelUI.account, panelUI.model, settings, clear,
        h('span', { class: 'gm-range-sep' }), rangeLabel, panelUI.from, h('span', { text: 'to' }), panelUI.to, applyRange);
      const form = h('div', { class: 'gm-form gm-document-form' }, panelUI.input, panelUI.send);
      panel.append(bar, panelUI.log, form);
    },
    async onShow() {
      if (!state.doc) { panelUI.log.replaceChildren(h('p', { class: 'hint', text: 'Open a PDF first.' })); return; }
      await accounts();
      const savedRange = (() => { try { return JSON.parse(localStorage.getItem(rangeKey()) || '{}'); } catch { return {}; } })();
      const count = state.doc.page_count || 1;
      activeRange = { from: Math.max(1, Math.min(count, Number(savedRange.from) || 1)), to: Math.max(1, Math.min(count, Number(savedRange.to) || Math.min(30, count))) };
      if (activeRange.to < activeRange.from) activeRange.to = count;
      panelUI.from.value = activeRange.from; panelUI.to.value = activeRange.to;
      panelUI.from.max = panelUI.to.max = count;
      if (activeRange.from === 1 && activeRange.to === count) { /* full document is the default scope */ }
      await loadHistory();
    },
  });
  Reader.on('doc:open', () => { loadedHash = ''; messages = []; if (state.tab === 'document-chat') loadHistory(); });
  Reader.on('doc:close', () => { loadedHash = ''; messages = []; });
})();
