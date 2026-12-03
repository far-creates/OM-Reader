import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { Icon } from "../components/Icon.jsx";
import { Modal } from "../components/Drawer.jsx";

const NODE_W = 220;
const NODE_H = 64;
const TONES = [
  { id: "slate", label: "Neutral" },
  { id: "teal", label: "Supports" },
  { id: "amber", label: "Review" },
  { id: "rose", label: "Contradicts" },
];

export default function CanvasView({ hubId, notify, onOpenReader }) {
  const [nodes, setNodes] = useState([]);
  const [edges, setEdges] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(null);
  const [connect, setConnect] = useState(null);
  const [linkFrom, setLinkFrom] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [note, setNote] = useState("");
  const [saved, setSaved] = useState("idle");
  const [memoOpen, setMemoOpen] = useState(false);
  const [memos, setMemos] = useState([]);
  const [memoState, setMemoState] = useState("idle");
  const [memoError, setMemoError] = useState("");

  const canvasRef = useRef(null);
  const dragRef = useRef(null);
  const saveTimer = useRef(null);
  const stateRef = useRef({ nodes: [], edges: [] });

  useEffect(() => {
    stateRef.current = { nodes, edges };
  }, [nodes, edges]);

  useEffect(() => {
    let alive = true;
    api.canvas(hubId)
      .then(({ canvas }) => {
        if (!alive) return;
        setNodes(canvas.nodes || []);
        setEdges(canvas.edges || []);
      })
      .catch((err) => alive && setError(err.message))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [hubId]);

  const persist = useCallback((nextNodes, nextEdges) => {
    setSaved("saving");
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(async () => {
      try {
        await api.saveCanvas(hubId, { nodes: nextNodes, edges: nextEdges });
        setSaved("saved");
      } catch (err) {
        setSaved("error");
        notify(`Canvas not saved: ${err.message}`);
      }
    }, 500);
  }, [hubId, notify]);

  const update = useCallback((nextNodes, nextEdges = stateRef.current.edges) => {
    setNodes(nextNodes);
    setEdges(nextEdges);
    persist(nextNodes, nextEdges);
  }, [persist]);

  const point = (event) => {
    const rect = canvasRef.current.getBoundingClientRect();
    return { x: (event.clientX - rect.left - pan.x) / zoom, y: (event.clientY - rect.top - pan.y) / zoom };
  };

  const onBackgroundDown = (event) => {
    if (event.target !== canvasRef.current && !event.target.classList.contains("canvas-layer")) return;
    setSelected(null);
    dragRef.current = { kind: "pan", startX: event.clientX, startY: event.clientY, pan };
  };

  const onNodeDown = (event, node) => {
    event.stopPropagation();
    if (connect !== null) return;
    setSelected(node.id);
    dragRef.current = {
      kind: "node",
      id: node.id,
      startX: event.clientX,
      startY: event.clientY,
      originX: node.x,
      originY: node.y,
      moved: false,
    };
  };

  useEffect(() => {
    const onMove = (event) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (drag.kind === "pan") {
        setPan({ x: drag.pan.x + (event.clientX - drag.startX), y: drag.pan.y + (event.clientY - drag.startY) });
        return;
      }
      const dx = (event.clientX - drag.startX) / zoom;
      const dy = (event.clientY - drag.startY) / zoom;
      if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
      setNodes((current) => current.map((item) => (
        item.id === drag.id ? { ...item, x: Math.max(0, drag.originX + dx), y: Math.max(0, drag.originY + dy) } : item
      )));
    };
    const onUp = () => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag?.kind === "node" && drag.moved) {
        setNodes((current) => {
          persist(current, stateRef.current.edges);
          return current;
        });
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [zoom, persist]);

  const addNote = (event) => {
    event.preventDefault();
    const label = note.trim();
    if (!label) return;
    const node = {
      id: `n-${Date.now().toString(36)}`,
      kind: "note",
      label: label.slice(0, 120),
      detail: "",
      tone: "slate",
      x: 40 + (nodes.length % 4) * 60,
      y: 40 + (nodes.length % 5) * 80,
    };
    setNote("");
    update([...nodes, node]);
    setSelected(node.id);
  };

  const openMemos = () => {
    setMemoOpen(true);
    if (memoState === "loaded" || memoState === "loading") return;
    setMemoState("loading");
    setMemoError("");
    api.memos()
      .then(({ memos: list }) => {
        setMemos(list || []);
        setMemoState("loaded");
      })
      .catch((err) => {
        setMemoError(err.message);
        setMemoState("error");
      });
  };

  const addMemoNode = (memo) => {
    if (!memo) return;
    const node = {
      id: `n-${Date.now().toString(36)}`,
      kind: "memo",
      label: (memo.title || memo.text || "Memo").slice(0, 120),
      detail: (memo.text || "").slice(0, 1200),
      tone: "amber",
      ref_kind: "memo",
      ref_id: memo.id || "",
      ref_path: memo.doc_path || "",
      ref_page: memo.page || null,
      x: 40 + (nodes.length % 4) * 60,
      y: 40 + (nodes.length % 5) * 80,
    };
    update([...nodes, node]);
    setSelected(node.id);
    setMemoOpen(false);
  };

  const nodeClick = (node) => {
    if (connect === null) return;
    if (!linkFrom) {
      setLinkFrom(node.id);
      return;
    }
    if (linkFrom === node.id) {
      setLinkFrom(null);
      return;
    }
    const edge = {
      id: `e-${Date.now().toString(36)}`,
      source: linkFrom,
      target: node.id,
      label: connect || "",
    };
    update(nodes, [...edges, edge]);
    setLinkFrom(null);
  };

  const removeSelected = () => {
    if (!selected) return;
    update(
      nodes.filter((node) => node.id !== selected),
      edges.filter((edge) => edge.source !== selected && edge.target !== selected),
    );
    setSelected(null);
  };

  const editSelected = (patch) => {
    update(nodes.map((node) => (node.id === selected ? { ...node, ...patch } : node)));
  };

  const byId = Object.fromEntries(nodes.map((node) => [node.id, node]));
  const selectedNode = nodes.find((node) => node.id === selected);

  // Anchor an edge on the side of each card that faces the other, so the line never runs
  // underneath a node and the label sits in open canvas.
  const anchor = (from, to) => {
    const a = byId[from];
    const b = byId[to];
    if (!a || !b) return null;
    const rightward = b.x + NODE_W / 2 >= a.x + NODE_W / 2;
    const start = { x: rightward ? a.x + NODE_W : a.x, y: a.y + (a.detail ? 52 : 32) };
    const end = { x: rightward ? b.x : b.x + NODE_W, y: b.y + (b.detail ? 52 : 32) };
    return { start, end };
  };

  const width = Math.max(1200, ...nodes.map((node) => node.x + NODE_W + 80));
  const height = Math.max(700, ...nodes.map((node) => node.y + NODE_H + 80));

  return (
    <>
      <section className="hero" style={{ marginBottom: 16 }}>
        <div>
          <span className="eyebrow"><Icon name="graph" size={13} /> Canvas</span>
          <h1>Arrange what you found</h1>
          <p className="lede">
            Pull cells from the matrix into a spatial argument: claims, contrasts, gaps. Positions and
            links are stored in the same database as the matrix.
          </p>
        </div>
        <div className="actions">
          <span className="hint" aria-live="polite">
            {saved === "saving" ? "Saving…" : saved === "error" ? "Not saved" : saved === "saved" ? "Saved" : ""}
          </span>
        </div>
      </section>

      {error && (
        <div className="alert" role="alert" style={{ marginBottom: 12 }}>
          <Icon name="alert" /> <span>{error}</span>
        </div>
      )}

      <div className="canvas-shell">
        <div className="canvas-toolbar">
          <form onSubmit={addNote} style={{ display: "flex", gap: 8, flex: 1, minWidth: 200 }}>
            <label className="visually-hidden" htmlFor="new-note">New note</label>
            <input
              id="new-note"
              className="input"
              style={{ maxWidth: 280, height: 32 }}
              placeholder="New note title"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
            <button type="submit" className="btn btn-sm" disabled={!note.trim()}>
              <Icon name="plus" size={13} /> Add note
            </button>
          </form>

          <button type="button" className="btn btn-sm" onClick={openMemos}>
            <Icon name="pin" size={13} /> Add memo
          </button>
          <button
            type="button"
            className="btn btn-sm"
            aria-pressed={connect !== null}
            style={connect !== null ? { borderColor: "var(--accent)", color: "var(--accent)", background: "var(--accent-soft)" } : undefined}
            onClick={() => { setConnect(connect === null ? "" : null); setLinkFrom(null); }}
          >
            <Icon name="link" size={13} /> {connect === null ? "Connect" : "Pick two nodes"}
          </button>
          <button type="button" className="btn btn-sm" onClick={removeSelected} disabled={!selected}>
            <Icon name="trash" size={13} /> Delete
          </button>
          <button type="button" className="icon-btn" onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.1).toFixed(2)))} aria-label="Zoom out">
            <Icon name="zoomOut" />
          </button>
          <button type="button" className="icon-btn" onClick={() => setZoom((z) => Math.min(1.8, +(z + 0.1).toFixed(2)))} aria-label="Zoom in">
            <Icon name="zoomIn" />
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}>
            Reset view
          </button>
        </div>

        <div
          className="canvas"
          ref={canvasRef}
          onPointerDown={onBackgroundDown}
          onWheel={(event) => {
            if (!event.ctrlKey && !event.metaKey) return;
            event.preventDefault();
            setZoom((z) => Math.min(1.8, Math.max(0.5, +(z - event.deltaY * 0.001).toFixed(2))));
          }}
          role="application"
          aria-label="Research canvas"
        >
          <div className="canvas-layer" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}>
            <svg className="canvas-edges" width={width} height={height} aria-hidden="true">
              {edges.map((edge) => {
                const points = anchor(edge.source, edge.target);
                if (!points) return null;
                const { start: from, end: to } = points;
                const midX = (from.x + to.x) / 2;
                return (
                  <g key={edge.id}>
                    <path d={`M ${from.x} ${from.y} C ${midX} ${from.y}, ${midX} ${to.y}, ${to.x} ${to.y}`} />
                    {edge.label ? (
                      <text
                        x={midX}
                        y={(from.y + to.y) / 2 - 6}
                        textAnchor="middle"
                        stroke="var(--surface)"
                        strokeWidth="4"
                        paintOrder="stroke"
                      >
                        {edge.label}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </svg>

            {nodes.map((node) => (
              <div
                key={node.id}
                className="node"
                data-tone={node.tone}
                data-selected={selected === node.id}
                style={{ left: node.x, top: node.y }}
                onPointerDown={(event) => onNodeDown(event, node)}
                onClick={() => nodeClick(node)}
                onDoubleClick={() => { setSelected(node.id); setConnect(null); }}
                role="button"
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setSelected(node.id);
                  }
                }}
                aria-label={`${node.kind}: ${node.label}`}
              >
                <span className="node-kind">{node.kind === "cell" ? "matrix cell" : node.kind}</span>
                <div className="node-label">{node.label || "Untitled"}</div>
                {node.detail ? <div className="node-detail">{node.detail.slice(0, 110)}</div> : null}
                {node.ref_path ? (
                  <button
                    type="button"
                    className="node-open"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpenReader?.(node.ref_path, node.ref_page || 1);
                    }}
                    title="Open the source PDF at this page"
                  >
                    <Icon name="book" size={12} /> Page {node.ref_page || 1}
                  </button>
                ) : null}
              </div>
            ))}
          </div>

          {!loading && !nodes.length && (
            <div className="canvas-empty">
              <div>
                <h3>Nothing here yet</h3>
                <p className="hint" style={{ maxWidth: 340 }}>
                  Type a note above, or open the matrix and use “Add to canvas” on any cell.
                </p>
              </div>
            </div>
          )}
        </div>
      </div>

      {selectedNode && (
        <div className="matrix-wrap" style={{ marginTop: 16, padding: 16, display: "grid", gap: 12 }}>
          <div className="row-2">
            <div className="field">
              <label htmlFor="node-label">Label</label>
              <input
                id="node-label"
                className="input"
                value={selectedNode.label}
                onChange={(event) => editSelected({ label: event.target.value.slice(0, 120) })}
              />
            </div>
            <div className="field">
              <label htmlFor="node-tone">Tone</label>
              <select
                id="node-tone"
                className="select"
                value={selectedNode.tone}
                onChange={(event) => editSelected({ tone: event.target.value })}
              >
                {TONES.map((tone) => <option key={tone.id} value={tone.id}>{tone.label}</option>)}
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor="node-detail">Detail</label>
            <textarea
              id="node-detail"
              className="textarea"
              style={{ minHeight: 70 }}
              value={selectedNode.detail || ""}
              onChange={(event) => editSelected({ detail: event.target.value.slice(0, 1200) })}
            />
          </div>
          {selectedNode.ref_path ? (
            <button
              type="button"
              className="btn btn-sm"
              style={{ justifySelf: "start" }}
              onClick={() => onOpenReader(selectedNode.ref_path, selectedNode.ref_page || 1)}
            >
              <Icon name="book" size={13} /> Open source · page {selectedNode.ref_page || 1}
            </button>
          ) : null}
          <p className="hint">
            {connect !== null
              ? linkFrom
                ? "Now click the node this one should point at."
                : "Click a node to start a link."
              : "Drag to move, double-click to select, or use Connect to draw an edge."}
          </p>
        </div>
      )}

      <Modal open={memoOpen} onClose={() => setMemoOpen(false)} title="Add a memo from your PDFs" eyebrow="Memo to canvas">
        {memoState === "loading" ? <p className="hint">Loading memos…</p> : null}
        {memoError ? (
          <p className="hint" style={{ color: "var(--danger)" }}>
            <Icon name="alert" /> {memoError}
          </p>
        ) : null}
        {memoState === "loaded" && !memos.length ? (
          <p className="hint">No memos yet. Highlight text in a PDF, save it as a memo, then add it here.</p>
        ) : null}
        <ul className="memo-list">
          {memos.map((memo) => (
            <li key={memo.id}>
              <button type="button" className="memo-row" onClick={() => addMemoNode(memo)}>
                <span className="memo-row-title">{memo.title || memo.text?.slice(0, 80) || "Memo"}</span>
                <span className="memo-row-meta">
                  {memo.notebookName || "Notebook"}
                  {memo.page ? ` · page ${memo.page}` : ""}
                  {memo.doc_path ? "" : " · no linked file"}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Modal>
    </>
  );
}
