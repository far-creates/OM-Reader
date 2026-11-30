/* Sample plugin: "Stats" tab — the browser half of plugins/stats.py
 *
 * Every file in this folder is loaded automatically and has access to `Reader`:
 *   Reader.addTab({ id, title, init, onShow })
 *   Reader.on('doc:open' | 'page:change' | 'zoom:change', fn)
 *   Reader.api(url), Reader.h(tag, props, ...kids), Reader.goTo(n), Reader.toast(msg)
 *   Reader.state  → { doc, page, zoom, ... }
 */
Reader.addTab({
  id: 'stats',
  title: 'Stats',
  async onShow(panel) {
    const { h, api, state } = Reader;
    const doc = state.doc;
    if (!doc) {
      delete panel.dataset.doc;
      panel.replaceChildren(h('p', { class: 'hint', text: 'Open a PDF first.' }));
      return;
    }
    if (panel.dataset.doc === doc.id) return;          // already computed for this document
    panel.dataset.doc = doc.id;
    panel.replaceChildren(h('p', { class: 'hint', text: 'Calculating…' }));

    try {
      const s = await api(`/api/doc/${doc.id}/stats`);
      if (state.doc?.id !== doc.id) return;
      const rows = [
        ['Pages', s.pages],
        ['Words', s.words.toLocaleString('en-US')],
        ['Estimated reading time', s.minutes ? `${s.minutes} min` : '—'],
      ];
      if (doc.title) rows.unshift(['Title', doc.title]);
      if (doc.author) rows.unshift(['Author', doc.author]);
      panel.replaceChildren(h('dl', { class: 'stats' },
        ...rows.flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: String(v), dir: 'auto' })])));
    } catch (err) {
      panel.replaceChildren(h('p', { class: 'hint', text: err.message }));
    }
  },
});
