import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "./api.js";
import { Icon } from "./components/Icon.jsx";
import { Modal } from "./components/Drawer.jsx";
import { PomodoroDock, PomodoroView } from "./components/Pomodoro.jsx";
import { usePomodoro } from "./lib/pomodoro.js";
import MatrixView from "./views/MatrixView.jsx";
import CanvasView from "./views/CanvasView.jsx";
import StationsView from "./views/StationsView.jsx";
import ReaderView from "./views/ReaderView.jsx";
import OrganizeView from "./views/OrganizeView.jsx";

const NAV = [
  {
    caption: "Work spaces",
    items: [
      { id: "stations", label: "Stations", icon: "folder" },
      { id: "reader", label: "Reader", icon: "book" },
      { id: "canvas", label: "Canvas", icon: "graph" },
      { id: "matrix", label: "Matrix", icon: "grid" },
      { id: "organize", label: "Organize", icon: "filter" },
    ],
  },
  {
    caption: "Tools",
    items: [{ id: "pomodoro", label: "Pomodoro", icon: "clock" }],
  },
];

const TITLES = {
  stations: "Stations",
  reader: "Reader",
  canvas: "Canvas",
  matrix: "Matrix",
  organize: "Organize",
  pomodoro: "Pomodoro",
};

function readView() {
  const view = (window.location.hash || "").replace(/^#\/?/, "");
  if (!view) return "stations";
  if (view === "query") return "organize";
  return TITLES[view] ? view : "stations";
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("om-hub-theme", theme);
}

export default function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem("om-hub-theme") || "light");
  const [hubs, setHubs] = useState([]);
  const [hubId, setHubId] = useState("");
  const [view, setView] = useState(readView);
  const [navOpen, setNavOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [toast, setToast] = useState(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [readerTarget, setReaderTarget] = useState(null);
  const [readerDoc, setReaderDoc] = useState(null);
  const pomo = usePomodoro();

  useEffect(() => { applyTheme(theme); }, [theme]);

  useEffect(() => {
    function onHash() { setView(readView()); }
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const notify = useCallback((message, isError = false) => {
    setToast({ message, isError });
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), isError(toast) ? 5200 : 3200);
    return () => clearTimeout(timer);
  }, [toast]);

  function isError(item) { return item?.isError; }

  const loadHubs = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const data = await api.hubs();
      const list = data.hubs || [];
      setHubs(list);
      const remembered = localStorage.getItem("om-hub-id");
      const next = list.find((hub) => hub.id === remembered)?.id || list[0]?.id || "";
      setHubId((current) => (list.some((hub) => hub.id === current) ? current : next));
    } catch (err) {
      setLoadError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadHubs(); }, [loadHubs]);

  useEffect(() => {
    if (hubId) localStorage.setItem("om-hub-id", hubId);
  }, [hubId]);

  const currentHub = useMemo(() => hubs.find((hub) => hub.id === hubId) || null, [hubs, hubId]);

  const navigate = useCallback((next) => {
    setView(next);
    setNavOpen(false);
    window.location.hash = next === "stations" ? "" : `#/${next}`;
    window.scrollTo?.({ top: 0 });
  }, []);

  const openInReader = useCallback((target) => {
    setReaderTarget({ ...target, at: Date.now() });
    navigate("reader");
  }, [navigate]);

  const createHub = async (event) => {
    event.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    try {
      const data = await api.createHub(newName.trim());
      const fresh = await api.hubs();
      setHubs(fresh.hubs);
      setHubId(data.hub.id);
      setCreateOpen(false);
      setNewName("");
      notify(`Hub "${data.hub.name}" created`);
    } catch (err) {
      notify(err.message, true);
    } finally {
      setCreating(false);
    }
  };

  const needsHub = ["canvas", "matrix", "organize"].includes(view);
  const docName = readerDoc?.name || "";

  const body = (() => {
    if (needsHub && !currentHub) {
      return (
        <div className="empty-state card" style={{ padding: 40 }}>
          <Icon name="grid" size={26} />
          <strong>No hub selected</strong>
          <p>Create a hub to collect papers, fill a matrix and arrange their memos.</p>
          <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}><Icon name="plus" size={14} />New hub</button>
        </div>
      );
    }
    if (view === "stations") return <StationsView notify={notify} onOpenReader={openInReader} />;
    if (view === "reader") return <ReaderView target={readerTarget} theme={theme} notify={notify} onDoc={setReaderDoc} />;
    if (view === "canvas") return <CanvasView hubId={currentHub.id} notify={notify} onOpenReader={openInReader} />;
    if (view === "matrix") {
      return (
        <MatrixView
          hubId={currentHub.id}
          hub={currentHub}
          notify={notify}
          onHubsChanged={loadHubs}
          onGoCanvas={() => navigate("canvas")}
          onOpenReader={openInReader}
        />
      );
    }
    if (view === "organize") return <OrganizeView hubId={currentHub.id} hub={currentHub} notify={notify} onOpenReader={openInReader} />;
    if (view === "pomodoro") return <PomodoroView pomo={pomo} view={view} />;
    return null;
  })();

  return (
    <div className={`app${view === "reader" ? " is-reader" : ""}${navOpen ? " nav-open" : ""}`}>
      <button type="button" className="mobile-backdrop" aria-label="Close navigation" onClick={() => setNavOpen(false)} />
      <aside className="rail" aria-label="Workspace navigation">
        <button type="button" className="rail-brand" onClick={() => navigate("stations")}>
          <span className="rail-mark">OM</span>
          <span className="rail-title">
            <strong>Research Hub</strong>
            <span>one research environment</span>
          </span>
        </button>

        <div className="rail-scroll">
          {NAV.map((group) => (
            <nav key={group.caption} className="rail-group" aria-label={group.caption}>
              <p className="rail-caption">{group.caption}</p>
              {group.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="rail-item"
                  aria-current={view === item.id ? "page" : undefined}
                  onClick={() => navigate(item.id)}
                >
                  <Icon name={item.icon} size={16} />
                  {item.label}
                  {item.id === "pomodoro" && pomo.running && <span className="rail-badge">{Math.ceil(pomo.remaining / 60)}m</span>}
                  {item.id === "pomodoro" && !pomo.running && pomo.todaySessions.length > 0 && (
                    <span className="rail-badge">{pomo.todaySessions.length}</span>
                  )}
                </button>
              ))}
            </nav>
          ))}
        </div>

        <div className="rail-foot">
          <div className="mini-hub">
            <span className="dot" />
            <strong>{currentHub ? currentHub.name : "No hub yet"}</strong>
          </div>
          <button type="button" className="rail-item" onClick={() => setSettingsOpen(true)}>
            <Icon name="settings" size={16} />
            Settings
          </button>
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <button type="button" className="icon-btn nav-toggle" aria-label="Open navigation" onClick={() => setNavOpen(true)}>
            <Icon name="menu" size={18} />
          </button>
          <div className="crumb">
            <strong>{currentHub ? currentHub.name : "Workspace"}</strong>
            <span>/</span>
            <span>{TITLES[view]}</span>
          </div>
          <div className="topbar-spacer" />
          <label className="hub-select">
            <span className="sr-only">Current hub</span>
            <select
              value={hubId}
              onChange={(e) => setHubId(e.target.value)}
              aria-label="Current hub"
              disabled={hubs.length === 0}
            >
              {hubs.length === 0 && <option value="">No hubs</option>}
              {hubs.map((hub) => (
                <option key={hub.id} value={hub.id}>{hub.name}{hub.is_sample ? " · sample" : ""}</option>
              ))}
            </select>
          </label>
          <button type="button" className="icon-btn" aria-label="New hub" title="New hub" onClick={() => setCreateOpen(true)}>
            <Icon name="plus" size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            title="Theme"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          >
            <Icon name={theme === "dark" ? "sun" : "moon"} size={16} />
          </button>
          <button type="button" className="icon-btn" aria-label="Settings" title="Settings" onClick={() => setSettingsOpen(true)}>
            <Icon name="settings" size={16} />
          </button>
        </header>

        {loadError && (
          <div className="alert" role="alert" style={{ margin: "12px 24px 0" }}>
            <Icon name="alert" size={15} />
            <span>Could not reach the hub store: {loadError}</span>
            <button type="button" className="btn btn-sm" onClick={loadHubs}>Retry</button>
          </div>
        )}

        <main className="stage">
          {view === "reader" ? body : (
            <section className="page">
              {loading ? (
                <div className="skeleton-rows" style={{ padding: 0 }}>
                  <div className="skeleton" style={{ height: 28, maxWidth: 260 }} />
                  <div className="skeleton" style={{ height: 14, maxWidth: 520 }} />
                  <div className="skeleton" style={{ height: 160, marginTop: 16 }} />
                </div>
              ) : body}
            </section>
          )}
        </main>
      </div>

      {view !== "pomodoro" && (
        <PomodoroDock pomo={pomo} view={view} docName={docName} onOpenHistory={() => navigate("pomodoro")} />
      )}

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        eyebrow="Research hub"
        title="New hub"
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setCreateOpen(false)}>Cancel</button>
            <button type="submit" form="new-hub" className="btn btn-primary" disabled={creating || !newName.trim()}>
              {creating ? "Creating…" : "Create hub"}
            </button>
          </>
        }
      >
        <form id="new-hub" onSubmit={createHub} style={{ display: "grid", gap: 10 }}>
          <label className="field">
            <span>Hub name</span>
            <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Retrieval practice review" maxLength={120} autoFocus />
          </label>
          <p className="pomo-sub" style={{ margin: 0 }}>A hub holds its own papers, matrix columns and canvas.</p>
        </form>
      </Modal>

      <Modal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        eyebrow="Settings"
        title="Workspace"
        footer={<button type="button" className="btn btn-primary" onClick={() => setSettingsOpen(false)}>Done</button>}
      >
        <div style={{ display: "grid", gap: 16 }}>
          <div className="field">
            <span>Appearance</span>
            <div className="seg-tabs">
              <button type="button" aria-pressed={theme === "light"} onClick={() => setTheme("light")}>Light</button>
              <button type="button" aria-pressed={theme === "dark"} onClick={() => setTheme("dark")}>Dark</button>
            </div>
          </div>
          <div className="field">
            <span>Pomodoro</span>
            <p className="pomo-sub" style={{ margin: 0 }}>
              Focus {pomo.settings.focusMin} min · break {pomo.settings.breakMin} min · goal {pomo.settings.goal} a day.
              Change these in <button type="button" className="link-button" onClick={() => { setSettingsOpen(false); navigate("pomodoro"); }}>Pomodoro</button>.
            </p>
          </div>
          <div className="field">
            <span>Reader</span>
            <p className="pomo-sub" style={{ margin: 0 }}>
              The reader keeps every feature inside the workspace. <a href="/reader" target="_blank" rel="noreferrer">Open it in its own tab</a> when you want a second screen.
            </p>
          </div>
        </div>
      </Modal>

      {toast && <div className="toast" data-tone={toast.isError ? "error" : undefined} role="status">{toast.message}</div>}
    </div>
  );
}
