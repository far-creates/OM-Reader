import { useMemo, useState } from "react";
import { Icon } from "./Icon.jsx";

const ACTIVITIES = ["Reading", "Matrix", "Canvas", "Organize", "Stations"];

function clock(seconds) {
  const m = Math.floor(Math.max(0, seconds) / 60);
  const s = Math.max(0, seconds) % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function heatLevel(count) {
  if (!count) return 0;
  if (count === 1) return 1;
  if (count === 2) return 2;
  if (count <= 4) return 3;
  return 4;
}

function heatmap(sessions) {
  const byDate = new Map();
  for (const s of sessions) byDate.set(s.date, (byDate.get(s.date) || 0) + 1);
  const end = new Date();
  end.setHours(0, 0, 0, 0);
  const start = new Date(end);
  start.setDate(start.getDate() - (26 * 7 - 1));
  start.setDate(start.getDate() - start.getDay());
  const cells = [];
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const key = d.toISOString().slice(0, 10);
    cells.push({ key, count: byDate.get(key) || 0, future: d > end });
  }
  return cells;
}

export function PomodoroDock({ pomo, view, docName, onOpenHistory }) {
  const [collapsed, setCollapsed] = useState(false);
  const progress = pomo.total ? ((pomo.total - pomo.remaining) / pomo.total) * 100 : 0;
  const phaseLabel = pomo.mode === "focus" ? "Focus" : "Break";
  const currentDoc = pomo.mode === "focus" ? docName || pomo.docName : "";

  if (collapsed) {
    return (
      <button type="button" className="pomo-dock is-collapsed" onClick={() => setCollapsed(false)} aria-label="Open Pomodoro">
        <span className="pomo-dock-head" style={{ borderBottom: 0 }}>
          <span className="dot" data-phase={pomo.running ? pomo.mode : "paused"} />
          {clock(pomo.remaining)}
        </span>
      </button>
    );
  }

  return (
    <section className="pomo-dock" aria-label="Pomodoro timer">
      <header className="pomo-dock-head">
        <span className="dot" data-phase={pomo.running ? pomo.mode : "paused"} />
        Pomodoro · {phaseLabel}
        <span style={{ marginLeft: "auto", display: "flex", gap: 2 }}>
          <button type="button" className="icon-btn" aria-label="Collapse Pomodoro" onClick={() => setCollapsed(true)}>
            <Icon name="chevron" size={14} />
          </button>
        </span>
      </header>
      <div className="pomo-dock-body">
        <div>
          <div className="pomo-clock" aria-live="polite">{clock(pomo.remaining)}</div>
          <div className="pomo-sub">
            {pomo.running ? (pomo.mode === "focus" ? `Working on ${currentDoc || pomo.activity}` : "Recover between sessions") : "Ready when you are"}
          </div>
        </div>
        <div className="pomo-track" aria-hidden="true"><i style={{ width: `${progress}%` }} /></div>
        {pomo.mode === "focus" && (
          <label className="field" style={{ gap: 4 }}>
            <span className="sr-only">Session activity</span>
            <select value={pomo.activity} onChange={(e) => pomo.setActivity(e.target.value)} aria-label="Session activity">
              {ACTIVITIES.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
        )}
        <div className="pomo-controls">
          {pomo.running ? (
            <button type="button" className="btn btn-primary btn-sm" onClick={pomo.pause}><Icon name="pause" />Pause</button>
          ) : (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => pomo.start()}>
              <Icon name="play" />{pomo.mode === "focus" ? "Start focus" : "Start break"}
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-sm" onClick={pomo.reset} aria-label="Reset timer"><Icon name="refresh" size={14} /></button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={pomo.skip} aria-label="Skip this phase"><Icon name="arrowRight" size={14} /></button>
        </div>
        {pomo.error && <div className="pomo-sub" role="alert" style={{ color: "var(--bad)" }}>{pomo.error}</div>}
      </div>
      <footer className="pomo-dock-foot">
        <span>
          {pomo.todaySessions.length} today · {pomo.todayMinutes} min
        </span>
        <button type="button" className="link-button" onClick={onOpenHistory}>History</button>
      </footer>
    </section>
  );
}

export function PomodoroView({ pomo, view }) {
  const cells = useMemo(() => heatmap(pomo.sessions), [pomo.sessions]);
  const [editing, setEditing] = useState(false);
  const byActivity = useMemo(() => {
    const map = new Map();
    for (const s of pomo.sessions) {
      const key = s.typeName || "Focus";
      const row = map.get(key) || { count: 0, minutes: 0 };
      row.count += 1;
      row.minutes += Math.round((s.durationSec || 0) / 60);
      map.set(key, row);
    }
    return [...map.entries()].sort((a, b) => b[1].minutes - a[1].minutes).slice(0, 6);
  }, [pomo.sessions]);

  return (
    <>
      <header className="view-head">
        <div>
          <span className="eyebrow">Tools</span>
          <h1>Pomodoro</h1>
          <p className="lede">One timer for the whole workspace. Start it here or from the dock, then read, fill the matrix or arrange memos while it runs.</p>
        </div>
        <div className="actions">
          <button type="button" className="btn btn-sm" onClick={() => setEditing((v) => !v)}>
            <Icon name="settings" size={14} />Settings
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => pomo.start(view === "reader" ? "Reading" : "Focus")}>
            <Icon name="play" size={14} />Start {pomo.settings.focusMin} min
          </button>
        </div>
      </header>

      {editing && (
        <div className="card toolbar-row" style={{ padding: 16, marginBottom: 16 }}>
          <label className="field" style={{ width: 130 }}>
            <span>Focus minutes</span>
            <input type="number" min="5" max="90" value={pomo.settings.focusMin} onChange={(e) => pomo.setSettings({ focusMin: Number(e.target.value) })} />
          </label>
          <label className="field" style={{ width: 130 }}>
            <span>Break minutes</span>
            <input type="number" min="1" max="30" value={pomo.settings.breakMin} onChange={(e) => pomo.setSettings({ breakMin: Number(e.target.value) })} />
          </label>
          <label className="field" style={{ width: 130 }}>
            <span>Daily goal</span>
            <input type="number" min="1" max="12" value={pomo.settings.goal} onChange={(e) => pomo.setSettings({ goal: Number(e.target.value) })} />
          </label>
        </div>
      )}

      <div className="pomo-panel">
        <div style={{ display: "grid", gap: 16 }}>
          <section className="card">
            <div className="results-head" style={{ padding: 0, borderBottom: 0, marginBottom: 12 }}>
              <h2>Last 26 weeks</h2>
              <span className="count">github-style heatmap</span>
            </div>
            <div className="heatmap" role="img" aria-label="Pomodoro sessions per day for the last six months">
              {cells.map((cell) => (
                <i key={cell.key} data-level={heatLevel(cell.count)} title={`${cell.key}: ${cell.count} session${cell.count === 1 ? "" : "s"}`} />
              ))}
            </div>
            <div className="station-card-meta" style={{ display: "flex", gap: 16, marginTop: 12, color: "var(--muted)", fontSize: "var(--step-2)" }}>
              <span><strong style={{ color: "var(--heading)", fontSize: "var(--step2)" }}>{pomo.todaySessions.length}</strong> today</span>
              <span><strong style={{ color: "var(--heading)", fontSize: "var(--step2)" }}>{pomo.todayMinutes}</strong> min today</span>
              <span><strong style={{ color: "var(--heading)", fontSize: "var(--step2)" }}>{pomo.settings.goal}</strong> daily goal</span>
            </div>
          </section>

          <section className="card">
            <div className="results-head" style={{ padding: 0, borderBottom: 0, marginBottom: 6 }}>
              <h2>Recent sessions</h2>
            </div>
            {pomo.sessions.length === 0 ? (
              <div className="empty-state" style={{ padding: "24px 8px" }}>
                <Icon name="clock" size={22} />
                <strong>No sessions yet</strong>
                <p>Start the timer above. Every completed session is stored once and shows here and in the reader's own dashboard.</p>
              </div>
            ) : (
              <div>
                {pomo.sessions.slice(0, 8).map((session) => (
                  <div key={session.id} className="session-row">
                    <span className="when">{session.date}</span>
                    <span className="name">{session.typeName}{session.docName ? ` · ${session.docName}` : ""}</span>
                    <span className="chip">{Math.round(session.durationSec / 60)} min</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <section className="card">
          <h2 style={{ marginBottom: 10 }}>Where the time goes</h2>
          {byActivity.length === 0 ? (
            <p className="pomo-sub">Sessions are grouped by the activity you pick in the dock.</p>
          ) : (
            byActivity.map(([name, row]) => (
              <div key={name} className="session-row">
                <span className="name">{name}</span>
                <span className="when">{row.count}×</span>
                <span className="chip">{row.minutes} min</span>
              </div>
            ))
          )}
        </section>
      </div>
    </>
  );
}
