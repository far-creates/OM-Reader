import { useCallback, useEffect, useState } from "react";
import { api } from "../api.js";
import { Icon } from "../components/Icon.jsx";

function formatSize(bytes) {
  if (!bytes) return "";
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export default function StationsView({ notify, onOpenReader }) {
  const [stations, setStations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [openId, setOpenId] = useState("");
  const [files, setFiles] = useState([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await api.stations();
      setStations(data.stations || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const openStation = async (station) => {
    if (openId === station.id) {
      setOpenId("");
      return;
    }
    setOpenId(station.id);
    setFilesLoading(true);
    setFilesError("");
    try {
      const data = await api.stationFiles(station.id);
      setFiles(data.files || []);
      if (!data.exists) setFilesError("That folder is no longer on this computer. Move the PDFs back or add the station again.");
    } catch (err) {
      setFilesError(err.message);
      setFiles([]);
    } finally {
      setFilesLoading(false);
    }
  };

  const submit = async (event) => {
    event.preventDefault();
    setFormError("");
    if (!path.trim()) {
      setFormError("Paste the folder path that holds the PDFs.");
      return;
    }
    setSaving(true);
    try {
      const data = await api.addStation(name.trim() || "Station", path.trim());
      await load();
      setAdding(false);
      setName("");
      setPath("");
      notify?.(`Station "${data.station.name}" added`);
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (station) => {
    if (!window.confirm(`Remove the station "${station.name}"? The PDFs on disk stay where they are.`)) return;
    try {
      await api.deleteStation(station.id);
      setStations((prev) => prev.filter((item) => item.id !== station.id));
      if (openId === station.id) setOpenId("");
      notify?.("Station removed");
    } catch (err) {
      notify?.(err.message, true);
    }
  };

  const active = stations.find((station) => station.id === openId);

  return (
    <>
      <header className="view-head">
        <div>
          <span className="eyebrow">Work spaces</span>
          <h1>Stations</h1>
          <p className="lede">A station is a folder of PDFs. Keep the folder where it is, come back any time, and open any paper straight into the reader at the page you need.</p>
        </div>
        <div className="actions">
          <button type="button" className="btn" onClick={load}><Icon name="refresh" size={14} />Rescan</button>
          <button type="button" className="btn btn-primary" onClick={() => { setAdding(true); setFormError(""); }}>
            <Icon name="plus" size={14} />Add station
          </button>
        </div>
      </header>

      {adding && (
        <form className="card" onSubmit={submit} style={{ padding: 16, marginBottom: 16, display: "grid", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <h2 style={{ fontSize: "var(--step-1)" }}>New station</h2>
            <button type="button" className="icon-btn" aria-label="Close" onClick={() => setAdding(false)}><Icon name="close" size={14} /></button>
          </div>
          <div style={{ display: "grid", gap: 10, gridTemplateColumns: "minmax(0, 220px) minmax(0, 1fr)" }} className="station-form">
            <label className="field">
              <span>Name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Methods literature" maxLength={80} />
            </label>
            <label className="field">
              <span>Folder path</span>
              <input value={path} onChange={(e) => setPath(e.target.value)} placeholder="/Users/you/Papers/Methods" />
            </label>
          </div>
          <p className="pomo-sub" style={{ margin: 0 }}>
            The folder is read in place, so renamed PDFs inside it still work. Subfolders are included.
          </p>
          {formError && <div role="alert" style={{ color: "var(--bad)", fontSize: "var(--step-1)" }}>{formError}</div>}
          <div className="filter-actions">
            <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? "Adding…" : "Add station"}</button>
            <button type="button" className="btn btn-ghost" onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </form>
      )}

      {loading && (
        <div className="station-grid" aria-hidden="true">
          {[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 118 }} />)}
        </div>
      )}

      {!loading && error && (
        <div className="empty-state">
          <Icon name="alert" size={22} />
          <strong>Could not load stations</strong>
          <p>{error}</p>
          <button type="button" className="btn" onClick={load}>Try again</button>
        </div>
      )}

      {!loading && !error && stations.length === 0 && (
        <div className="empty-state card" style={{ padding: 40 }}>
          <Icon name="folder" size={26} />
          <strong>No stations yet</strong>
          <p>Point the workspace at a folder of PDFs. The reader, citations and memos then know where every source lives.</p>
          <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}><Icon name="plus" size={14} />Add your first station</button>
        </div>
      )}

      {!loading && !error && stations.length > 0 && (
        <div className="station-grid">
          {stations.map((station) => (
            <article key={station.id} className="station-card">
              <div className="row">
                <div className="folder-icon"><Icon name="folder" size={18} /></div>
                <div style={{ display: "flex", gap: 4 }}>
                  <button type="button" className="icon-btn" onClick={() => remove(station)} aria-label={`Remove ${station.name}`}><Icon name="trash" size={14} /></button>
                </div>
              </div>
              <h2>{station.name}</h2>
              <div className="path" title={station.path}>{station.path}</div>
              <div className="meta">
                <span>{station.pdf_count} PDF{station.pdf_count === 1 ? "" : "s"}</span>
                {!station.exists && <span className="chip" data-tone="bad">Folder missing</span>}
              </div>
              <button type="button" className="btn btn-sm" onClick={() => openStation(station)} aria-expanded={openId === station.id}>
                {openId === station.id ? "Hide PDFs" : "Browse PDFs"}
                <Icon name="arrowRight" size={14} />
              </button>
            </article>
          ))}
        </div>
      )}

      {active && (
        <section className="station-files" aria-label={`${active.name} PDFs`}>
          <div className="station-files-head">
            <Icon name="folder" size={16} />
            <h2>{active.name}</h2>
            <span className="station-card-meta" style={{ color: "var(--muted)", fontSize: "var(--step-2)" }}>{active.path}</span>
          </div>
          {filesLoading && <div className="skeleton-rows">{[0, 1, 2].map((i) => <div key={i} className="skeleton" />)}</div>}
          {!filesLoading && filesError && <div className="empty-state"><Icon name="alert" size={20} /><strong>Files unavailable</strong><p>{filesError}</p></div>}
          {!filesLoading && !filesError && files.length === 0 && (
            <div className="empty-state"><Icon name="file" size={20} /><strong>No PDFs in this folder</strong><p>Add PDF files to {active.path} and rescan.</p></div>
          )}
          {!filesLoading && !filesError && files.map((file) => (
            <div key={file.path} className="file-row">
              <Icon name="file" size={16} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="name" title={file.path}>{file.rel}</div>
                <div className="sub">{formatSize(file.size)}</div>
              </div>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => onOpenReader({ path: file.path, page: 1, title: file.name })}>
                <Icon name="book" size={14} /><span>Read</span>
              </button>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
