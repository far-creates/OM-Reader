import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { Icon } from "../components/Icon.jsx";

const DEFAULT_SQL = `SELECT r.title,
       c.field_key,
       c.value,
       c.page,
       ROUND(c.confidence, 2) AS confidence
FROM cells c
JOIN resources r ON r.id = c.resource_id
ORDER BY r.title, c.field_key
LIMIT 12;`;

const SNIPPETS = [
  { label: "Low confidence cells", sql: `SELECT r.title, c.field_key, c.value, ROUND(c.confidence, 2) AS confidence\nFROM cells c JOIN resources r ON r.id = c.resource_id\nWHERE c.state = 'done' AND c.confidence < 0.6\nORDER BY c.confidence ASC;` },
  { label: "Overrides per column", sql: `SELECT field_key, COUNT(*) AS overrides\nFROM cells WHERE state = 'human'\nGROUP BY field_key ORDER BY overrides DESC;` },
  { label: "Cells without a quote", sql: `SELECT field_key, COUNT(*) AS cells\nFROM cells WHERE quote = '' AND state != 'pending'\nGROUP BY field_key;` },
  { label: "Resources and cell counts", sql: `SELECT r.title, COUNT(c.id) AS cells, SUM(c.state = 'done') AS extracted\nFROM resources r LEFT JOIN cells c ON c.resource_id = r.id\nGROUP BY r.id ORDER BY cells DESC;` },
];

export default function QueryView({ notify }) {
  const [schema, setSchema] = useState([]);
  const [sql, setSql] = useState(DEFAULT_SQL);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);
  const [elapsed, setElapsed] = useState(null);
  const areaRef = useRef(null);

  useEffect(() => {
    api.schema().then((data) => setSchema(data.tables)).catch((err) => setError(err.message));
    execute(DEFAULT_SQL);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const execute = async (text = sql) => {
    setRunning(true);
    setError("");
    const started = performance.now();
    try {
      const data = await api.query(text);
      setResult(data.result);
      setElapsed(Math.round(performance.now() - started));
    } catch (err) {
      setResult(null);
      setError(err.message);
      setElapsed(null);
    } finally {
      setRunning(false);
    }
  };

  const insert = (text) => {
    setSql(text);
    areaRef.current?.focus();
  };

  return (
    <>
      <section className="hero" style={{ marginBottom: 16 }}>
        <div>
          <span className="eyebrow"><Icon name="terminal" size={13} /> Query</span>
          <h1>The matrix is a database</h1>
          <p className="lede">
            Hubs, resources, cells and canvas nodes live in SQLite tables you can read directly. The
            console opens the file read-only, one SELECT at a time, with a five second ceiling.
          </p>
        </div>
      </section>

      <div className="query-grid">
        <aside className="schema-panel" aria-label="Schema">
          {schema.length === 0 && <p className="hint" style={{ padding: 8 }}>Loading schema…</p>}
          {schema.map((table) => (
            <div className="schema-table" key={table.table}>
              <button type="button" onClick={() => insert(`SELECT * FROM ${table.table} LIMIT 50;`)}>
                {table.table}
              </button>
              <div className="schema-cols">
                {table.columns.map((column) => `${column.name}`).join(" · ")}
              </div>
            </div>
          ))}
        </aside>

        <div className="query-main">
          <div className="field">
            <label htmlFor="sql">SQL</label>
            <textarea
              id="sql"
              ref={areaRef}
              className="textarea textarea-code"
              style={{ minHeight: 150 }}
              spellCheck={false}
              value={sql}
              onChange={(event) => setSql(event.target.value)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                  event.preventDefault();
                  execute();
                }
              }}
              aria-describedby="sql-hint"
            />
            <p className="hint" id="sql-hint">Read-only connection. Ctrl/Cmd + Enter runs the query.</p>
          </div>

          <div className="sql-bar">
            <button type="button" className="btn btn-primary" onClick={() => execute()} disabled={running || !sql.trim()}>
              <Icon name="play" size={13} /> {running ? "Running…" : "Run query"}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => insert(DEFAULT_SQL)}>Reset</button>
            <span className="hint" aria-live="polite">
              {result ? `${result.rows.length}${result.truncated ? "+" : ""} rows · ${elapsed} ms` : ""}
            </span>
            <span style={{ marginLeft: "auto" }} />
            {SNIPPETS.map((snippet) => (
              <button key={snippet.label} type="button" className="chip" onClick={() => insert(snippet.sql)}>
                {snippet.label}
              </button>
            ))}
          </div>

          {error && (
            <div className="alert" role="alert">
              <Icon name="alert" />
              <span>{error}</span>
            </div>
          )}

          {result && (
            <div className="results-wrap">
              <table className="result-table">
                <thead>
                  <tr>{result.columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr>
                </thead>
                <tbody>
                  {result.rows.map((row, index) => (
                    <tr key={index}>
                      {row.map((value, cell) => (
                        <td key={cell} title={value === null ? "NULL" : String(value)}>
                          {value === null ? <span style={{ color: "var(--faint)" }}>NULL</span> : String(value)}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {!result.rows.length && (
                    <tr><td colSpan={result.columns.length || 1} style={{ padding: 16, color: "var(--muted)" }}>No rows.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          <p className="hint">
            The database file is <code>Data/research/research.db</code>. Any SQLite tool can open it
            for reporting, and the schema is stable across restarts.
          </p>
        </div>
      </div>
    </>
  );
}
