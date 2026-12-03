import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.js";
import { Icon } from "../components/Icon.jsx";

const READER_URL = "/reader?embed=1";

export default function ReaderView({ target, theme, notify, onDoc }) {
  const frame = useRef(null);
  const [ready, setReady] = useState(false);
  const [doc, setDoc] = useState(null);
  const [pdfs, setPdfs] = useState([]);
  const [loadError, setLoadError] = useState("");
  const pending = useRef(null);

  useEffect(() => {
    api.pdfs().then((data) => setPdfs(data.pdfs || [])).catch(() => setPdfs([]));
  }, []);

  const post = useCallback((message) => {
    frame.current?.contentWindow?.postMessage(message, window.location.origin);
  }, []);

  const openPath = useCallback((path, page = 1) => {
    if (!path) return;
    payload.current = { type: "om:open", path, page };
    if (ready) {
      post(payload.current);
      payload.current = null;
    }
  }, [ready, post]);

  const payload = useRef(null);

  useEffect(() => {
    if (target?.path) {
      payload.current = { type: "om:open", path: target.path, page: target.page || 1 };
      if (ready) {
        post(payload.current);
        payload.current = null;
      }
    }
  }, [target, ready, post]);

  useEffect(() => {
    if (ready) post({ type: "om:theme", theme });
  }, [theme, ready, post]);

  useEffect(() => {
    function onMessage(event) {
      if (event.origin !== window.location.origin) return;
      const data = event.data;
      if (!data || data.source !== "om-reader") return;
      if (data.type === "ready") {
        setReady(true);
        post({ type: "om:theme", theme });
        if (payload.current) {
          post(payload.current);
          payload.current = null;
        }
      }
      if (data.type === "doc") {
        const next = { name: data.name || "", page: data.page || 1, pages: data.pages || 0, error: data.error || "" };
        setDoc(next);
        onDoc?.(next);
      }
      if (data.type === "error") {
        setLoadError(data.message || "The reader could not open that file.");
        notify?.(data.message || "The reader could not open that file.", true);
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [theme, ready, post, onDoc, notify]);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (!ready) setLoadError("The reader is taking longer than usual to start.");
    }, 9000);
    return () => clearTimeout(timer);
  }, [ready]);

  const stationPdfs = useMemo(() => pdfs, [pdfs]);

  const openFromStations = (event) => {
    const path = event.target.value;
    event.target.value = "";
    if (!path) return;
    const file = stationPdfs.find((item) => item.path === path);
    openPath(path, 1);
    if (file) notify?.(`Opening ${file.name} at page 1`);
  };

  return (
    <div className="stage-full">
      <div className="reader-bar">
        <div className="doc">
          <Icon name="book" size={16} />
          {doc?.name ? (
            <strong title={doc.name}>{doc.name}</strong>
          ) : (
            <strong>Reader</strong>
          )}
          {doc?.pages ? <span>page {doc.page} / {doc.pages}</span> : <span>Open a PDF from a station or the reader library</span>}
        </div>
        <label className="field-inline">
          <span className="sr-only">Open a PDF from a station</span>
          <select onChange={openFromStations} defaultValue="" aria-label="Open a PDF from a station" disabled={stationPdfs.length === 0}>
            <option value="">{stationPdfs.length ? "Open from stations…" : "No station PDFs yet"}</option>
            {stationPdfs.map((file) => (
              <option key={file.path} value={file.path}>{file.station_name} / {file.rel}</option>
            ))}
          </select>
        </label>
        <button type="button" className="icon-btn" aria-label="Reload reader" title="Reload reader" onClick={() => { setReady(false); setLoadError(""); frame.current?.contentWindow?.location.reload(); }}>
          <Icon name="refresh" size={15} />
        </button>
        <a className="icon-btn" href="/reader" target="_blank" rel="noreferrer" aria-label="Open the reader in a new tab" title="Open in a new tab">
          <Icon name="external" size={15} />
        </a>
      </div>
      <div className="reader-frame">
        {!ready && (
          <div className="reader-fallback" aria-live="polite">
            <div style={{ display: "grid", gap: 10, justifyItems: "center" }}>
              <span className="spinner" />
              <span style={{ color: "var(--muted)", fontSize: "var(--step-0)" }}>{loadError || "Starting the reader…"}</span>
            </div>
          </div>
        )}
        <iframe
          ref={frame}
          title="PDF reader"
          src={READER_URL}
          allow="clipboard-write"
          style={{ visibility: ready ? "visible" : "hidden", position: ready ? "static" : "absolute", inset: 0 }}
        />
      </div>
    </div>
  );
}
