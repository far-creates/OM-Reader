import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, addToCanvas } from "../api.js";
import { Icon } from "../components/Icon.jsx";
import { Drawer, Modal } from "../components/Drawer.jsx";

const FILTERS = [
  { id: "all", label: "All cells" },
  { id: "review", label: "Needs review" },
  { id: "overrides", label: "Overrides" },
  { id: "failed", label: "Failed" },
];

const isLow = (cell) => cell && cell.state === "done" && (cell.confidence ?? 0) < 0.6;

function cellMatches(cell, filter) {
  if (filter === "all") return true;
  if (!cell) return false;
  if (filter === "review") return isLow(cell) || cell.state === "failed";
  if (filter === "overrides") return cell.state === "human";
  if (filter === "failed") return cell.state === "failed";
  return true;
}

function valueText(cell) {
  if (!cell || cell.value === null || cell.value === undefined || cell.value === "") return "";
  return String(cell.value);
}

function shortDate(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export default function MatrixView({ hubId, hub, notify, onHubsChanged, onGoCanvas, onOpenReader }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [panel, setPanel] = useState(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const pollRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const result = await api.matrix(hubId);
      setData(result.matrix);
      setError("");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [hubId]);

  useEffect(() => {
    load();
  }, [load]);

  const job = data?.job;
  const running = job && (job.state === "queued" || job.state === "running");

  useEffect(() => {
    window.clearInterval(pollRef.current);
    if (!running || !job) return undefined;
    pollRef.current = window.setInterval(async () => {
      try {
        const { job: fresh } = await api.job(job.id);
        if (fresh.state !== "queued" && fresh.state !== "running") {
          window.clearInterval(pollRef.current);
          await load();
        } else {
          setData((current) => (current ? { ...current, job: { ...current.job, ...fresh } } : current));
        }
      } catch {
        window.clearInterval(pollRef.current);
      }
    }, 1200);
    return () => window.clearInterval(pollRef.current);
  }, [running, job, load]);

  const run = async () => {
    setBusy(true);
    try {
      await api.run(hubId);
      notify("Extraction started. Cells fill as each paper finishes.");
      await load();
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    try {
      await api.cancel(job.id);
      notify("Stopping after the current paper.");
      await load();
    } catch (err) {
      notify(err.message);
    }
  };

  const saveCell = async (cellId, value) => {
    await api.updateCell(cellId, { value });
    await load();
    notify("Override saved. Re-runs will keep your value.");
  };

  const pushToCanvas = async (node) => {
    try {
      await addToCanvas(hubId, node);
      notify("Added to the canvas.");
    } catch (err) {
      notify(err.message);
    }
  };

  const fields = data?.template?.fields || [];
  const resources = data?.resources || [];
  const stats = data?.stats || {};

  const counts = useMemo(() => {
    const cells = resources.flatMap((resource) => Object.values(resource.cells || {}));
    return {
      all: cells.length,
      review: cells.filter((cell) => cellMatches(cell, "review")).length,
      overrides: cells.filter((cell) => cellMatches(cell, "overrides")).length,
      failed: cells.filter((cell) => cellMatches(cell, "failed")).length,
    };
  }, [resources]);

  const visibleRows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return resources.filter((resource) => {
      const matchesSearch = !needle ||
        `${resource.title} ${resource.authors || ""} ${resource.year || ""} ${resource.venue || ""}`
          .toLowerCase().includes(needle);
      if (!matchesSearch) return false;
      if (filter === "all") return true;
      return Object.values(resource.cells || {}).some((cell) => cellMatches(cell, filter));
    });
  }, [resources, filter, search]);

  const selected = panel?.type === "cell" ? panel : null;

  return (
    <>
      <section className="hero">
        <div>
          <span className="eyebrow"><Icon name="grid" size={13} /> Synthesis matrix</span>
          <h1>Your papers, one auditable grid</h1>
          <p className="lede">
            Rows are resources, columns come from the extraction template. Every cell links back to
            its quote, page and model, so nothing in the review is unaccounted for.
          </p>
        </div>
        <div className="actions">
          <button type="button" className="btn btn-primary" onClick={run} disabled={busy || running || !resources.length}>
            <Icon name={running ? "stop" : "play"} size={14} />
            {running ? "Running…" : job && job.state !== "done" ? "Resume extraction" : "Run extraction"}
          </button>
          <a
            className="btn"
            href={`/api/research/hubs/${hubId}/export.csv`}
            aria-disabled={!resources.length}
            onClick={(event) => { if (!resources.length) event.preventDefault(); }}
          >
            <Icon name="download" size={14} /> Export CSV
          </a>
          <button type="button" className="btn btn-ghost" onClick={() => setPanel({ type: "template" })}>
            <Icon name="columns" size={14} /> Columns · {fields.length}
          </button>
        </div>
      </section>

      {hub?.is_sample && (
        <p className="sample-note">
          <Icon name="alert" size={15} />
          <span>
            <strong>Sample workspace.</strong> These papers, authors and numbers are invented to show
            the matrix working. Delete this hub from the hub list when your own papers are in.
          </span>
        </p>
      )}

      {loading && (
        <div className="loading-block" aria-busy="true" aria-label="Loading matrix">
          <div className="skeleton" style={{ height: 60, width: "100%" }} />
          <div className="skeleton loading-row" />
          <div className="skeleton loading-row" />
          <div className="skeleton loading-row" />
          <div className="skeleton loading-row" />
        </div>
      )}

      {!loading && error && (
        <div className="alert" role="alert" style={{ marginTop: 16 }}>
          <Icon name="alert" />
          <span>Could not load this hub: {error}</span>
          <button type="button" className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={load}>Retry</button>
        </div>
      )}

      {!loading && !error && data && (
        <>
          <div className="stats">
            <div className="stat">
              <div className="stat-value">{stats.resources ?? 0}</div>
              <div className="stat-label">resources</div>
            </div>
            <div className="stat">
              <div className="stat-value">{stats.filled ?? 0}<span style={{ color: "var(--muted)", fontSize: 15 }}> / {(stats.resources || 0) * (stats.columns || 0)}</span></div>
              <div className="stat-label">cells extracted</div>
            </div>
            <div className={`stat${stats.low_confidence ? " stat-alert" : ""}`}>
              <div className="stat-value">{stats.low_confidence ?? 0}</div>
              <div className="stat-label">need review</div>
            </div>
            <div className="stat">
              <div className="stat-value">{stats.overrides ?? 0}</div>
              <div className="stat-label">your overrides</div>
            </div>
          </div>

          {job && (
            <RunBar job={job} running={running} onCancel={cancel} onRun={run} busy={busy} notify={notify} />
          )}

          <div className="toolbar">
            <div className="chips" role="group" aria-label="Filter cells">
              {FILTERS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="chip"
                  aria-pressed={filter === item.id}
                  onClick={() => setFilter(item.id)}
                >
                  {item.label}
                  <span className="chip-count">{counts[item.id]}</span>
                </button>
              ))}
            </div>
            <div className="search">
              <Icon name="search" size={15} />
              <label className="visually-hidden" htmlFor="matrix-search">Search resources</label>
              <input
                id="matrix-search"
                type="search"
                placeholder="Search resources"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <button type="button" className="btn" onClick={() => setAdding(true)}>
              <Icon name="plus" size={14} /> Add resource
            </button>
          </div>

          {!resources.length ? (
            <div className="empty">
              <h3>No resources yet</h3>
              <p>
                Paste the text of a paper, one page per block, and mark pages with <code>[page 2]</code>.
                Extraction reads that text and records which page every quote came from.
              </p>
              <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
                <Icon name="plus" size={14} /> Add your first paper
              </button>
            </div>
          ) : (
            <div className="matrix-wrap">
              <table className="matrix">
                <caption className="visually-hidden">
                  Synthesis matrix: rows are resources, columns are template fields.
                </caption>
                <colgroup>
                  <col style={{ width: "var(--col-resource)" }} />
                  {fields.map((field) => (
                    <col key={field.key} style={{ width: "var(--col-field)" }} />
                  ))}
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col" className="col-resource">
                      Resource <span style={{ fontWeight: 400, color: "var(--faint)" }}>{visibleRows.length}/{resources.length}</span>
                    </th>
                    {fields.map((field) => (
                      <th key={field.key} scope="col">
                        {field.label}
                        <span className="th-type">{field.type === "number" ? "number" : field.type === "enum" ? field.options.join(" · ") || "enum" : "text"}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((resource) => (
                    <tr key={resource.id}>
                      <th scope="row" className="col-resource" style={{ padding: 0 }}>
                        <button
                          type="button"
                          className="resource-cell"
                          onClick={() => setPanel({ type: "resource", resource })}
                          title={`${resource.title}${resource.authors ? " — " + resource.authors : ""}${
                            resource.year ? " · " + resource.year : ""
                          }${resource.venue ? " · " + resource.venue : ""}`}
                        >
                          <span className="state-dot" data-state={resource.state} />
                          <span style={{ minWidth: 0 }}>
                            <span className="resource-title">{resource.title}</span>
                            <span className="resource-meta">
                              {[resource.authors, resource.year, resource.venue].filter(Boolean).join(" · ") || "No citation details"}
                            </span>
                          </span>
                        </button>
                      </th>
                      {fields.map((field) => {
                        const cell = resource.cells?.[field.key];
                        return (
                          <td key={field.key}>
                            <Cell
                              cell={cell}
                              field={field}
                              dimmed={filter !== "all" && !cellMatches(cell, filter)}
                              onOpen={() => setPanel({ type: "cell", cell, field, resource })}
                            />
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                  {!visibleRows.length && (
                    <tr>
                      <td colSpan={fields.length + 1} style={{ padding: 24, color: "var(--muted)" }}>
                        Nothing matches this filter. <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setFilter("all"); setSearch(""); }}>Clear filters</button>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      <Drawer
        open={!!selected}
        onClose={() => setPanel(null)}
        eyebrow={selected ? selected.field.label : ""}
        title={selected ? selected.resource.title : ""}
        footer={
          selected && selected.cell && selected.cell.state !== "failed" ? (
            <>
              <button type="submit" className="btn btn-primary" form="cell-form">
                Save override
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => pushToCanvas({
                  kind: "cell",
                  ref_kind: "cell",
                  ref_id: selected.cell.id,
                  label: `${selected.field.label}: ${valueText(selected.cell).slice(0, 60) || "empty"}`,
                  detail: selected.cell.quote || selected.resource.title,
                  tone: isLow(selected.cell) ? "amber" : "teal",
                  ref_path: selected.resource.doc_path || "",
                  ref_page: selected.cell.page || null,
                })}
              >
                Add to canvas
              </button>
            </>
          ) : (
            selected && (
              <button type="button" className="btn btn-primary" onClick={() => { setPanel(null); run(); }} disabled={running || busy}>
                <Icon name="play" size={14} /> Run extraction
              </button>
            )
          )
        }
      >
        {selected && (
          <CellPanel
            cell={selected.cell}
            field={selected.field}
            resource={selected.resource}
            running={running}
            onSave={async (value) => {
              if (!selected.cell?.id) return;
              await saveCell(selected.cell.id, value);
              setPanel(null);
            }}
            onOpenCanvas={onGoCanvas}
            onOpenResource={() => setPanel({ type: "resource", resource: selected.resource })}
            onOpenReader={onOpenReader}
          />
        )}
      </Drawer>

      <Drawer
        open={panel?.type === "resource"}
        onClose={() => setPanel(null)}
        eyebrow="Resource"
        title={panel?.resource?.title || ""}
        footer={
          <>
            <button type="submit" form="resource-form" className="btn btn-primary">Save resource</button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={async () => {
                if (!window.confirm("Delete this resource and its cells? This cannot be undone.")) return;
                await api.deleteResource(panel.resource.id);
                setPanel(null);
                await load();
                onHubsChanged();
                notify("Resource deleted.");
              }}
            >
              Delete
            </button>
          </>
        }
      >
        {panel?.type === "resource" && (
          <ResourcePanel
            hubId={hubId}
            resource={panel.resource}
            onSave={async (payload) => {
              try {
                await api.updateResource(panel.resource.id, payload);
                setPanel(null);
                await load();
                notify("Resource saved. Run extraction to refresh its cells.");
              } catch (err) {
                notify(err.message);
              }
            }}
          />
        )}
      </Drawer>

      <Drawer
        open={panel?.type === "template"}
        onClose={() => setPanel(null)}
        eyebrow="Extraction template"
        title="Matrix columns"
        footer={
          <>
            <button type="submit" form="template-form" className="btn btn-primary">Save columns</button>
            <button type="button" className="btn" onClick={() => setPanel(null)}>Cancel</button>
          </>
        }
      >
        {panel?.type === "template" && data?.template && (
          <TemplatePanel
            template={data.template}
            onSave={async (payload) => {
              try {
                const result = await api.saveTemplate(hubId, payload);
                setPanel(null);
                await load();
                notify(`Columns saved — template v${result.template.version}. The next run re-extracts.`);
              } catch (err) {
                notify(err.message);
              }
            }}
          />
        )}
      </Drawer>

      <AddResourceModal
        open={adding}
        onClose={() => setAdding(false)}
        onSubmit={async (payload) => {
          try {
            await api.addResource(hubId, payload);
            setAdding(false);
            await load();
            onHubsChanged();
            notify("Resource added. Run extraction to fill its cells.");
          } catch (err) {
            notify(err.message);
          }
        }}
      />
    </>
  );
}

function RunBar({ job, running, onCancel, onRun, busy, notify }) {
  const done = job.finished_cells || 0;
  const failed = job.failed_cells || 0;
  const total = job.total || 0;
  const percent = total ? Math.round((Math.min(total, done + failed) / total) * 100) : 0;
  const tone = job.state === "failed" ? "danger" : job.state === "done" || job.state === "running" ? "ok" : "warn";
  const titles = {
    running: "Extraction running",
    queued: "Queued",
    failed: "Run stopped",
    cancelled: "Run stopped by you",
    done: job.failed_cells ? "Finished with errors" : "Last run finished",
  };
  return (
    <div className="runbar" data-tone={tone === "ok" ? undefined : tone}>
      <span className="state-dot" data-state={running ? "running" : job.state === "failed" ? "failed" : "done"} />
      <div style={{ minWidth: 0 }}>
        <div className="runbar-title">{titles[job.state] || job.state}</div>
        <div className="runbar-text">
          {job.message || `${done} of ${total} cells`}
          {running && ` · ${done + failed}/${total} cells`}
        </div>
        {running && (
          <div className="progress" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
            <span style={{ width: `${percent}%` }} />
          </div>
        )}
      </div>
      <div className="runbar-actions">
        {running ? (
          <button type="button" className="btn btn-sm" onClick={onCancel}>Stop</button>
        ) : (
          <button type="button" className="btn btn-sm" onClick={onRun} disabled={busy}>
            {job.state === "done" && !job.failed_cells ? "Run again" : "Retry failed"}
          </button>
        )}
        <a className="btn btn-sm btn-ghost" href={`/api/research/hubs/${job.hub_id}/export.csv?job=${job.id}`}>CSV</a>
      </div>
    </div>
  );
}

function Cell({ cell, field, dimmed, onOpen }) {
  const state = cell?.state;
  const value = valueText(cell);
  const low = isLow(cell);
  return (
    <button
      type="button"
      className="cell"
      data-state={state}
      style={dimmed ? { opacity: 0.4 } : undefined}
      onClick={onOpen}
      aria-label={`${field.label}: ${value || (state === "failed" ? "failed" : "empty")}`}
    >
      {state === "failed" ? (
        <>
          <span className="cell-failed">Failed</span>
          <span className="cell-meta">{cell?.error?.slice(0, 42) || "No detail"}</span>
        </>
      ) : state === "pending" ? (
        <span className="cell-pending">Waiting…</span>
      ) : value ? (
        <>
          <span className="cell-value">{value}</span>
          <span className="cell-meta">
            {state === "done" && (
              <span className="conf" data-low={low} title={`Confidence ${Math.round((cell.confidence ?? 0) * 100)}%`}>
                <span style={{ width: `${Math.round((cell.confidence ?? 0) * 100)}%` }} />
              </span>
            )}
            {cell?.page ? `p.${cell.page}` : ""}
            {state === "human" && <span className="tag tag-human">edited</span>}
            {low && <span className="tag tag-low">check</span>}
          </span>
        </>
      ) : state ? (
        <span className="cell-empty">Not reported</span>
      ) : (
        <span className="cell-empty">No run yet</span>
      )}
    </button>
  );
}

function CellPanel({ cell, field, resource, running, onSave, onOpenCanvas, onOpenResource, onOpenReader }) {
  const [value, setValue] = useState(valueText(cell));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    setValue(valueText(cell));
  }, [cell]);

  const submit = async (event) => {
    event.preventDefault();
    setSaving(true);
    setErr("");
    try {
      await onSave(value);
    } catch (error) {
      setErr(error.message);
    } finally {
      setSaving(false);
    }
  };

  if (!cell) {
    return (
      <>
        <div className="alert" data-tone="ok">
          <Icon name="play" />
          <span>This column has no values yet. Run extraction to fill it from the source text.</span>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenResource}>
          <Icon name="external" size={13} /> Open source text
        </button>
      </>
    );
  }

  return (
    <>
      {cell.state === "failed" && (
        <div className="alert" role="alert">
          <Icon name="alert" />
          <span>{cell.error || "This cell failed and was not retried."}</span>
        </div>
      )}

      {cell.quote ? (
        <div className="prov">
          <p className="prov-quote">{cell.quote}</p>
          <div className="prov-meta">
            {cell.page ? <span>Page {cell.page}</span> : null}
            {cell.confidence !== null && cell.confidence !== undefined && (
              <span>Confidence {Math.round(cell.confidence * 100)}%</span>
            )}
            {cell.model ? <span>{cell.model}</span> : null}
          </div>
          {resource.doc_path ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm prov-open"
              onClick={() => onOpenReader(resource.doc_path, cell.page || 1)}
            >
              <Icon name="book" size={13} /> Open page {cell.page || 1} in reader
            </button>
          ) : null}
        </div>
      ) : (
        <p className="hint">
          {cell.state === "human"
            ? "You wrote this value — no quote is attached."
            : "The model returned no supporting quote for this cell."}
        </p>
      )}

      <dl className="meta-grid">
        <div className="meta-item">
          <dt>State</dt>
          <dd>{cell.state === "human" ? "Human override" : cell.state}</dd>
        </div>
        <div className="meta-item">
          <dt>Extracted</dt>
          <dd>{shortDate(cell.extracted_at || cell.edited_at)}</dd>
        </div>
        <div className="meta-item">
          <dt>Resource</dt>
          <dd style={{ fontSize: 13 }}>{resource.year || "n.d."}</dd>
        </div>
        <div className="meta-item">
          <dt>Column type</dt>
          <dd>{field.type}</dd>
        </div>
      </dl>

      <form id="cell-form" onSubmit={submit} className="field">
        <label htmlFor="cell-value">Value</label>
        <textarea
          id="cell-value"
          className="textarea"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={field.type === "number" ? "e.g. 0.41" : "Write the value you can defend"}
          aria-invalid={!!err}
        />
        <p className="hint">Saving stores this as your override. Re-runs keep it instead of overwriting.</p>
        {err && <p className="error-text" role="alert">{err}</p>}
      </form>

      <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenResource} style={{ alignSelf: "flex-start" }}>
        <Icon name="external" size={13} /> Open source text
      </button>
      {running && <p className="hint">A run is in progress; this cell updates when it reaches this paper.</p>}
    </>
  );
}

function ResourcePanel({ hubId, resource, onSave }) {
  const [form, setForm] = useState({
    title: resource.title,
    authors: resource.authors || "",
    year: resource.year ?? "",
    venue: resource.venue || "",
    source_text: "",
  });
  const [loadedText, setLoadedText] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoadedText(false);
    api.hub(hubId)
      .then((data) => {
        if (!alive) return;
        const full = data.hub.resources.find((r) => r.id === resource.id);
        setForm((current) => ({ ...current, source_text: full?.text ?? "" }));
      })
      .catch(() => {})
      .finally(() => alive && setLoadedText(true));
    return () => { alive = false; };
  }, [hubId, resource.id]);

  const submit = async (event) => {
    event.preventDefault();
    if (!form.title.trim()) {
      setError("A resource needs a title.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSave(form);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form id="resource-form" onSubmit={submit} className="field" style={{ gap: 16 }}>
      <div className="field">
        <label htmlFor="res-title">Title</label>
        <input
          id="res-title"
          className="input"
          value={form.title}
          onChange={(event) => setForm({ ...form, title: event.target.value })}
          aria-invalid={!!error && !form.title.trim()}
        />
      </div>
      <div className="row-2">
        <div className="field">
          <label htmlFor="res-authors">Authors</label>
          <input
            id="res-authors"
            className="input"
            value={form.authors}
            onChange={(event) => setForm({ ...form, authors: event.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="res-year">Year</label>
          <input
            id="res-year"
            className="input"
            inputMode="numeric"
            value={form.year}
            onChange={(event) => setForm({ ...form, year: event.target.value })}
          />
        </div>
      </div>
      <div className="field">
        <label htmlFor="res-venue">Venue</label>
        <input
          id="res-venue"
          className="input"
          value={form.venue}
          onChange={(event) => setForm({ ...form, venue: event.target.value })}
        />
      </div>
      <div className="field">
        <label htmlFor="res-text">Source text</label>
        <textarea
          id="res-text"
          className="textarea textarea-code"
          style={{ minHeight: 180 }}
          value={loadedText ? form.source_text : "Loading…"}
          onChange={(event) => setForm({ ...form, source_text: event.target.value })}
          readOnly={!loadedText}
          placeholder="Paste the text, marking pages like [page 1]"
        />
        <p className="hint">
          Extraction only reads what is here. Page markers like <code>[page 4]</code> become the
          page number on every quote.
        </p>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      <p className="hint">Saving keeps everything you typed, including when the save fails.</p>
    </form>
  );
}

function TemplatePanel({ template, onSave }) {
  const [fields, setFields] = useState(() => template.fields.map((f) => ({ ...f, options: (f.options || []).join(", ") })));
  const [instruction, setInstruction] = useState(template.instruction || "");
  const [name, setName] = useState(template.name);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const update = (index, patch) => {
    setFields((current) => current.map((f, i) => (i === index ? { ...f, ...patch } : f)));
  };

  const move = (index, delta) => {
    setFields((current) => {
      const next = [...current];
      const target = index + delta;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const submit = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await onSave({
        name,
        instruction,
        fields: fields.map((f) => ({
          key: f.key,
          label: f.label,
          type: f.type,
          prompt: f.prompt,
          options: f.type === "enum" ? String(f.options || "").split(",").map((o) => o.trim()).filter(Boolean) : [],
        })),
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form id="template-form" onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="field">
        <label htmlFor="tpl-name">Template name</label>
        <input id="tpl-name" className="input" value={name} onChange={(event) => setName(event.target.value)} />
      </div>

      <div className="field">
        <span className="label">Columns</span>
        <div className="col-list">
          {fields.map((field, index) => (
            <div className="col-item" key={field.key}>
              <div className="field">
                <label className="visually-hidden" htmlFor={`f-label-${index}`}>Column label</label>
                <input
                  id={`f-label-${index}`}
                  className="input"
                  value={field.label}
                  onChange={(event) => update(index, { label: event.target.value })}
                />
                <label className="visually-hidden" htmlFor={`f-prompt-${index}`}>Extraction hint</label>
                <input
                  id={`f-prompt-${index}`}
                  className="input"
                  placeholder="What to extract"
                  value={field.prompt || ""}
                  onChange={(event) => update(index, { prompt: event.target.value })}
                />
                {field.type === "enum" && (
                  <input
                    className="input"
                    aria-label="Allowed values, comma separated"
                    placeholder="experimental, observational"
                    value={field.options || ""}
                    onChange={(event) => update(index, { options: event.target.value })}
                  />
                )}
              </div>
              <select
                className="select"
                aria-label={`Type for ${field.label}`}
                value={field.type}
                onChange={(event) => update(index, { type: event.target.value })}
              >
                <option value="text">text</option>
                <option value="long">sentence</option>
                <option value="number">number</option>
                <option value="enum">enum</option>
              </select>
              <div className="col-actions">
                <button type="button" onClick={() => move(index, -1)} aria-label={`Move ${field.label} left`}>←</button>
                <button type="button" onClick={() => move(index, 1)} aria-label={`Move ${field.label} right`}>→</button>
                <button
                  type="button"
                  onClick={() => setFields((current) => current.filter((_, i) => i !== index))}
                  aria-label={`Remove ${field.label}`}
                  disabled={fields.length === 1}
                >
                  ×
                </button>
              </div>
            </div>
          ))}
        </div>
        <button
          type="button"
          className="btn btn-sm"
          style={{ alignSelf: "flex-start" }}
          onClick={() => setFields((current) => [...current, { key: `field_${current.length + 1}_${Date.now().toString(36)}`, label: "New column", type: "text", prompt: "", options: "" }])}
        >
          <Icon name="plus" size={13} /> Add column
        </button>
      </div>

      <div className="field">
        <label htmlFor="tpl-instruction">Instruction given to the model</label>
        <textarea
          id="tpl-instruction"
          className="textarea"
          value={instruction}
          onChange={(event) => setInstruction(event.target.value)}
        />
        <p className="hint">
          Saving bumps the template version, so the next run re-extracts with these columns and
          ignores cached values from the old version. Your overrides are kept.
        </p>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
    </form>
  );
}

function AddResourceModal({ open, onClose, onSubmit }) {
  const [form, setForm] = useState({ title: "", authors: "", year: "", venue: "", text: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setForm({ title: "", authors: "", year: "", venue: "", text: "" });
  }, [open]);

  const submit = async (event) => {
    event.preventDefault();
    if (!form.title.trim()) {
      setError("A resource needs a title.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSubmit(form);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      eyebrow="New resource"
      title="Add a paper"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" form="add-resource" className="btn btn-primary" disabled={busy}>
            {busy ? "Adding…" : "Add resource"}
          </button>
        </>
      }
    >
      <form id="add-resource" onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="field">
          <label htmlFor="add-title">Title</label>
          <input
            id="add-title"
            className="input"
            value={form.title}
            onChange={(event) => setForm({ ...form, title: event.target.value })}
            aria-invalid={!!error && !form.title.trim()}
            placeholder="Reading on screen versus paper"
          />
        </div>
        <div className="row-2">
          <div className="field">
            <label htmlFor="add-authors">Authors</label>
            <input id="add-authors" className="input" value={form.authors} onChange={(event) => setForm({ ...form, authors: event.target.value })} placeholder="Doe, J. & Roe, R." />
          </div>
          <div className="field">
            <label htmlFor="add-year">Year</label>
            <input id="add-year" className="input" inputMode="numeric" value={form.year} onChange={(event) => setForm({ ...form, year: event.target.value })} placeholder="2024" />
          </div>
        </div>
        <div className="field">
          <label htmlFor="add-venue">Venue</label>
          <input id="add-venue" className="input" value={form.venue} onChange={(event) => setForm({ ...form, venue: event.target.value })} placeholder="Journal of Applied Cognition" />
        </div>
        <div className="field">
          <label htmlFor="add-text">Source text</label>
          <textarea
            id="add-text"
            className="textarea"
            style={{ minHeight: 140 }}
            value={form.text}
            onChange={(event) => setForm({ ...form, text: event.target.value })}
            placeholder={"[page 1] We tested 120 students…\n\n[page 2] The intervention lasted six weeks…"}
          />
          <p className="hint">Mark pages as [page N]. Cells without source text cannot be extracted.</p>
        </div>
        {error && <p className="error-text" role="alert">{error}</p>}
      </form>
    </Modal>
  );
}
