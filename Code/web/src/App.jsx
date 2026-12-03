import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "./api.js";
import { Icon } from "./components/Icon.jsx";
import { Modal } from "./components/Drawer.jsx";
import MatrixView from "./views/MatrixView.jsx";
import CanvasView from "./views/CanvasView.jsx";
import QueryView from "./views/QueryView.jsx";

const VIEWS = [
  { id: "matrix", label: "Matrix", icon: "grid" },
  { id: "canvas", label: "Canvas", icon: "graph" },
  { id: "query", label: "Query", icon: "terminal" },
];

export default function App() {
  const [hubs, setHubs] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [hubId, setHubId] = useState("");
  const [view, setView] = useState(() => {
    const hash = window.location.hash.replace("#", "");
    return VIEWS.some((v) => v.id === hash) ? hash : "matrix";
  });
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme || "light");
  const [toast, setToast] = useState("");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);

  const notify = useCallback((message) => {
    setToast(message);
    window.clearTimeout(notify._timer);
    notify._timer = window.setTimeout(() => setToast(""), 3200);
  }, []);

  const loadHubs = useCallback(async () => {
    setLoadError("");
    try {
      const data = await api.hubs();
      setHubs(data.hubs);
      if (!hubId && data.hubs.length) setHubId(data.hubs[0].id);
      if (hubId && data.hubs.length && !data.hubs.some((h) => h.id === hubId)) setHubId(data.hubs[0].id);
      return data.hubs;
    } catch (error) {
      setLoadError(error.message);
      setHubs([]);
      return [];
    }
  }, [hubId]);

  useEffect(() => {
    loadHubs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("om-hub-theme", theme);
  }, [theme]);

  const navigate = (next) => {
    setView(next);
    window.location.hash = next === "matrix" ? "" : next;
  };

  const createHub = async (event) => {
    event.preventDefault();
    if (!newName.trim() || busy) return;
    setBusy(true);
    try {
      const data = await api.createHub(newName.trim());
      const fresh = await api.hubs();
      setHubs(fresh.hubs);
      setHubId(data.hub.id);
      setCreating(false);
      setNewName("");
      navigate("matrix");
      notify("Hub created. Add resources or load the sample.");
    } catch (error) {
      notify(error.message);
    } finally {
      setBusy(false);
    }
  };

  const loadSample = async () => {
    setBusy(true);
    try {
      const data = await api.sample();
      const fresh = await api.hubs();
      setHubs(fresh.hubs);
      setHubId(data.hub.id);
      notify(data.created ? "Sample hub loaded — it is labelled Sample." : "Sample hub opened.");
    } catch (error) {
      notify(error.message);
    } finally {
      setBusy(false);
    }
  };

  const currentHub = useMemo(() => (hubs || []).find((h) => h.id === hubId) || null, [hubs, hubId]);

  return (
    <div className="shell">
      <header className="topbar">
        <a className="btn btn-sm btn-ghost app-link" href="/" title="Open the PDF reader">
          <Icon name="file" size={14} />
          <span className="app-link-text">Reader</span>
        </a>

        <div className="brand">
          <span className="brand-mark" aria-hidden="true">OM</span>
          <span>
            <span className="brand-name">Research hub</span>
          </span>
        </div>

        {currentHub && (
          <div className="hub-select">
            <label className="visually-hidden" htmlFor="hub-picker">Active hub</label>
            <select
              id="hub-picker"
              value={hubId}
              onChange={(event) => setHubId(event.target.value)}
            >
              {(hubs || []).map((hub) => (
                <option key={hub.id} value={hub.id}>
                  {hub.is_sample ? "Sample · " : ""}{hub.name}
                </option>
              ))}
            </select>
            <button type="button" className="icon-btn" onClick={() => setCreating(true)} aria-label="Create hub" title="New hub">
              <Icon name="plus" />
            </button>
          </div>
        )}

        <div className="topbar-spacer" />

        <nav className="seg" aria-label="Workspace views">
          {VIEWS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-current={view === item.id ? "page" : undefined}
              onClick={() => navigate(item.id)}
            >
              <Icon name={item.icon} size={14} />
              {item.label}
            </button>
          ))}
        </nav>

        <button
          type="button"
          className="icon-btn"
          onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          title={theme === "dark" ? "Light theme" : "Dark theme"}
        >
          <Icon name={theme === "dark" ? "sun" : "moon"} />
        </button>
      </header>

      <main className="page">
        {loadError && (
          <div className="alert" role="alert" style={{ marginBottom: 16 }}>
            <Icon name="alert" />
            <span>Could not reach the hub store: {loadError}</span>
            <button type="button" className="btn btn-sm" onClick={loadHubs} style={{ marginLeft: "auto" }}>
              Retry
            </button>
          </div>
        )}

        {hubs === null && (
          <div className="loading-block" aria-busy="true" aria-label="Loading hubs">
            <div className="skeleton" style={{ height: 28, width: 280 }} />
            <div className="skeleton" style={{ height: 16, width: 420, maxWidth: "100%" }} />
            <div className="skeleton loading-row" />
            <div className="skeleton loading-row" />
            <div className="skeleton loading-row" />
          </div>
        )}

        {hubs !== null && hubs.length === 0 && (
          <section className="empty" aria-labelledby="onboarding-title">
            <span className="eyebrow"><Icon name="grid" size={13} /> Synthesis matrix</span>
            <h3 id="onboarding-title">Your papers, one auditable grid</h3>
            <p>
              Rows are resources, columns come from your extraction template. Every cell keeps the
              quote, page and model behind it. Start with the sample workspace, or create a hub and
              add your own papers.
            </p>
            <div className="actions" style={{ justifyContent: "flex-start", marginTop: 8 }}>
              <button type="button" className="btn btn-primary" onClick={loadSample} disabled={busy}>
                <Icon name="play" size={14} /> Load sample hub
              </button>
              <button type="button" className="btn" onClick={() => setCreating(true)}>
                <Icon name="plus" size={14} /> Create a hub
              </button>
            </div>
          </section>
        )}

        {currentHub && view === "matrix" && (
          <MatrixView key={hubId} hubId={hubId} hub={currentHub} notify={notify} onHubsChanged={loadHubs} onGoCanvas={() => navigate("canvas")} />
        )}
        {currentHub && view === "canvas" && <CanvasView key={hubId} hubId={hubId} notify={notify} />}
        {currentHub && view === "query" && <QueryView notify={notify} />}
      </main>

      <Modal
        open={creating}
        onClose={() => setCreating(false)}
        eyebrow="New workspace"
        title="Create a research hub"
        footer={
          <>
            <button type="button" className="btn" onClick={() => setCreating(false)}>Cancel</button>
            <button type="submit" form="create-hub" className="btn btn-primary" disabled={busy || !newName.trim()}>
              {busy ? "Creating…" : "Create hub"}
            </button>
          </>
        }
      >
        <form id="create-hub" onSubmit={createHub} className="field">
          <label htmlFor="hub-name">Hub name</label>
          <input
            id="hub-name"
            className="input"
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            placeholder="e.g. Reading comprehension review"
            maxLength={120}
            autoComplete="off"
          />
          <p className="hint">You get a default Methods matrix (method, sample, design, key finding) you can edit at any time.</p>
        </form>
      </Modal>

      {toast && (
        <div className="toast" role="status">{toast}</div>
      )}
    </div>
  );
}
