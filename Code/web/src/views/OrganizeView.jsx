import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import { Icon } from "../components/Icon.jsx";

const q = (value) => `'${String(value ?? "").replace(/'/g, "''")}'`;
const like = (value) => q(`%${String(value).replace(/%/g, "\\%")}%`);

const MODES = [
  { id: "papers", label: "Papers" },
  { id: "claims", label: "Claims" },
  { id: "memos", label: "Memos" },
];

export default function OrganizeView({ hubId, hub, notify, onOpenReader }) {
  const [mode, setMode] = useState("papers");
  const [text, setText] = useState("");
  const [stationPath, setStationPath] = useState("");
  const [fieldKey, setFieldKey] = useState("");
  const [minConfidence, setMinConfidence] = useState("");
  const [hasQuote, setHasQuote] = useState(false);
  const [state, setState] = useState("");
  const [rows, setRows] = useState(null);
  const [columns, setColumns] = useState([]);
  const [sql, setSql] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [stations, setStations] = useState([]);
  const [advanced, setAdvanced] = useState(false);
  const [advancedSql, setAdvancedSql] = useState("SELECT r.title, c.field_key, c.value, c.confidence\nFROM cells c JOIN resources r ON r.id = c.resource_id\nLIMIT 50;");

  const fields = hub?.template?.fields || [];

  useEffect(() => {
    api.stations().then((data) => setStations(data.stations || [])).catch(() => {});
  }, []);

  const buildSql = useCallback(() => {
    if (mode === "papers") {
      const where = [`hub_id = ${q(hubId)}`];
      if (text.trim()) where.push(`(title LIKE ${like(text)} OR authors LIKE ${like(text)} OR venue LIKE ${like(text)})`);
      if (state) where.push(`state = ${q(state)}`);
      if (stationPath) where.push(`doc_path LIKE ${q(`${stationPath}/%`)}`);
      return `SELECT title, authors, year, state, doc_path FROM resources WHERE ${where.join(" AND ")} ORDER BY title LIMIT 200`;
    }
    if (mode === "claims") {
      const where = [`r.hub_id = ${q(hubId)}`, `c.state = 'done'`];
      if (text.trim()) where.push(`(c.value LIKE ${like(text)} OR c.quote LIKE ${like(text)} OR r.title LIKE ${like(text)})`);
      if (fieldKey) where.push(`c.field_key = ${q(fieldKey)}`);
      if (minConfidence !== "") where.push(`c.confidence >= ${Number(minConfidence) || 0}`);
      if (hasQuote) where.push(`c.quote != ''`);
      if (stationPath) where.push(`r.doc_path LIKE ${q(`${stationPath}/%`)}`);
      return `SELECT r.title, c.field_key, c.value, c.quote, c.page, c.confidence, r.doc_path FROM cells c JOIN resources r ON r.id = c.resource_id WHERE ${where.join(" AND ")} ORDER BY r.title, c.field_key LIMIT 200`;
    }
    const where = ["1 = 1"];
    if (text.trim()) where.push(`(title LIKE ${like(text)} OR body LIKE ${like(text)} OR file LIKE ${like(text)})`);
    if (stationPath) where.push(`doc_path LIKE ${q(`${stationPath}/%`)}`);
    return `SELECT title, body, emoji, file, page, doc_path, notebook_name FROM memos WHERE ${where.join(" AND ")} ORDER BY created DESC LIMIT 200`;
  }, [mode, hubId, text, state, stationPath, fieldKey, minConfidence, hasQuote]);

  const runFilter = async (event) => {
    event?.preventDefault();
    const statement = buildSql();
    setSql(statement);
    setRunning(true);
    setError("");
    try {
      const data = await api.query(statement);
      setColumns(data.result.columns);
      setRows(data.result.rows);
    } catch (err) {
      setError(err.message);
      setRows(null);
    } finally {
      setRunning(false);
    }
  };

  const runAdvanced = async () => {
    setRunning(true);
    setError("");
    try {
      const data = await api.query(advancedSql);
      setColumns(data.result.columns);
      setRows(data.result.rows);
      setSql(advancedSql);
    } catch (err) {
      setError(err.message);
    } finally {
      setRunning(false);
    }
  };

  const reset = () => {
    setText("");
    setStationPath("");
    setFieldKey("");
    setMinConfidence("");
    setHasQuote(false);
    setState("");
    setRows(null);
    setError("");
  };

  const index = useMemo(() => Object.fromEntries(columns.map((c, i) => [c, i])), [columns]);

  const openPdf = (path, page) => {
    if (!path) {
      notify?.("No PDF is linked to this row yet.", true);
      return;
    }
    onOpenReader({ path, page: page || 1 });
  };

  const rowFor = (row) => {
    if (mode === "papers") {
      return {
        key: `${row[index.title]}-${row[index.doc_path] || ""}`,
        title: row[index.title],
        meta: [row[index.authors], row[index.year]].filter(Boolean).join(" · "),
        body: "",
        page: null,
        path: row[index.doc_path],
        chip: row[index.state],
      };
    }
    if (mode === "claims") {
      return {
        key: `${row[index.title]}-${row[index.field_key]}-${row[index.value]}`,
        title: `${row[index.field_key]} · ${row[index.title] || "untitled"}`,
        meta: [
          row[index.confidence] != null ? `${Math.round(row[index.confidence] * 100)}% confidence` : "",
          row[index.page] ? `page ${row[index.page]}` : "",
        ].filter(Boolean).join(" · "),
        body: row[index.quote] ? `“${row[index.quote]}”` : row[index.value] || "",
        raw: row[index.value],
        page: row[index.page],
        path: row[index.doc_path],
      };
    }
    return {
      key: `${row[index.file]}-${row[index.page]}-${row[index.title]}`,
      title: `${row[index.emoji] || ""} ${row[index.title] || "Memo"}`.trim(),
      meta: [row[index.notebook_name], row[index.file], row[index.page] ? `page ${row[index.page]}` : ""].filter(Boolean).join(" · "),
      body: row[index.body],
      page: row[index.page],
      path: row[index.doc_path],
    };
  };

  return (
    <>
      <header className="view-head">
        <div>
          <span className="eyebrow">Organize</span>
          <h1>Filter everything</h1>
          <p className="lede">Build a filter in plain controls. The workspace turns it into a read-only SQL query over the same tables the matrix and memos use.</p>
        </div>
        <div className="actions">
          <button type="button" className="btn" onClick={reset}><Icon name="close" size={14} />Clear</button>
          <button type="button" className="btn btn-primary" onClick={runFilter} disabled={running}>
            {running ? <span className="spinner" /> : <Icon name="filter" size={14} />}Run filter
          </button>
        </div>
      </header>

      <div className="organize">
        <form className="filters" onSubmit={runFilter} aria-label="Filter builder">
          <div className="seg-tabs" role="group" aria-label="What to filter">
            {MODES.map((item) => (
              <button key={item.id} type="button" aria-pressed={mode === item.id} onClick={() => { setMode(item.id); setRows(null); }}>
                {item.label}
              </button>
            ))}
          </div>

          <label className="field">
            <span>Contains words</span>
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="effect size, retrieval…" />
          </label>

          <label className="field">
            <span>Station</span>
            <select value={stationPath} onChange={(e) => setStationPath(e.target.value)}>
              <option value="">Any station</option>
              {stations.map((station) => <option key={station.id} value={station.path}>{station.name}</option>)}
            </select>
          </label>

          {mode === "papers" && (
            <label className="field">
              <span>Extraction state</span>
              <select value={state} onChange={(e) => setState(e.target.value)}>
                <option value="">Any state</option>
                <option value="done">Done</option>
                <option value="queued">Queued</option>
                <option value="failed">Failed</option>
              </select>
            </label>
          )}

          {mode === "claims" && (
            <>
              <label className="field">
                <span>Matrix column</span>
                <select value={fieldKey} onChange={(e) => setFieldKey(e.target.value)}>
                  <option value="">Any column</option>
                  {fields.map((field) => <option key={field.key} value={field.key}>{field.label}</option>)}
                </select>
              </label>
              <label className="field">
                <span>Minimum confidence</span>
                <input type="number" min="0" max="100" step="5" value={minConfidence} onChange={(e) => setMinConfidence(e.target.value)} placeholder="0" />
              </label>
              <label className="check-row" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "var(--step-1)" }}>
                <input type="checkbox" checked={hasQuote} onChange={(e) => setHasQuote(e.target.checked)} />
                Only claims with a quoted source
              </label>
            </>
          )}

          <div className="filter-actions">
            <button type="submit" className="btn btn-primary btn-sm" disabled={running}>{running ? "Running…" : "Apply filter"}</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={reset}>Reset</button>
          </div>

          <details className="sql-details">
            <summary>SQL behind this filter</summary>
            <pre>{sql || buildSql()}</pre>
          </details>
        </form>

        <section className="results" aria-live="polite">
          <div className="results-head">
            <h2>{rows ? `${rows.length} result${rows.length === 1 ? "" : "s"}` : "Results"}</h2>
            {rows && <span className="count">{mode}</span>}
            <span style={{ flex: 1 }} />
            <button type="button" className="link-button" onClick={() => setAdvanced((v) => !v)}>{advanced ? "Hide SQL console" : "Advanced SQL"}</button>
          </div>

          {advanced && (
            <div style={{ padding: 16, borderBottom: "1px solid var(--border)", display: "grid", gap: 8 }}>
              <label className="field">
                <span>Read-only query</span>
                <textarea rows={4} value={advancedSql} onChange={(e) => setAdvancedSql(e.target.value)} spellCheck={false} style={{ fontFamily: "var(--font-mono)", fontSize: "var(--step-2)" }} />
              </label>
              <div><button type="button" className="btn btn-sm" onClick={runAdvanced} disabled={running}>Run query</button></div>
            </div>
          )}

          {running && <div className="skeleton-rows">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" />)}</div>}

          {!running && error && (
            <div className="empty-state" role="alert">
              <Icon name="alert" size={22} />
              <strong>The query did not run</strong>
              <p>{error}</p>
              <button type="button" className="btn" onClick={runFilter}>Try again</button>
            </div>
          )}

          {!running && !error && rows === null && (
            <div className="empty-state">
              <Icon name="filter" size={22} />
              <strong>No filter applied yet</strong>
              <p>Pick Papers, Claims or Memos on the left, add a word or a column, then run the filter.</p>
            </div>
          )}

          {!running && !error && rows !== null && rows.length === 0 && (
            <div className="empty-state">
              <Icon name="search" size={22} />
              <strong>Nothing matched</strong>
              <p>Loosen the words or the station and run again.</p>
            </div>
          )}

          {!running && !error && rows !== null && rows.length > 0 && (
            <div className="result-list">
              {rows.map((row, i) => {
                const item = rowFor(row);
                return (
                  <div key={`${item.key}-${i}`} className="result-row">
                    <div>
                      <div className="title-line">
                        <strong>{item.title || "Untitled"}</strong>
                        {item.chip && <span className="chip" data-tone={item.chip === "done" ? "good" : item.chip === "failed" ? "bad" : undefined}>{item.chip}</span>}
                        {item.meta && <span style={{ color: "var(--faint)", fontSize: "var(--step-2)" }}>{item.meta}</span>}
                      </div>
                      {item.body && <div className="quote">{item.body}</div>}
                      {mode === "claims" && item.raw && <div className="raw" style={{ marginTop: 4 }}>{item.raw}</div>}
                    </div>
                    <div className="row-actions">
                      <button type="button" className="btn btn-sm" onClick={() => openPdf(item.path, item.page)} disabled={!item.path} title={item.path ? `Open ${item.path}` : "Link a PDF to this item first"}>
                        <Icon name="external" size={14} />{item.page ? `Page ${item.page}` : "Open PDF"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
