import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon.jsx";

function useDismiss(open, onClose, ref) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const timer = window.setTimeout(() => {
      const target = ref.current?.querySelector("input, textarea, select, button");
      target?.focus();
    }, 40);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
      window.clearTimeout(timer);
    };
  }, [open, onClose, ref]);
}

export function Drawer({ open, onClose, eyebrow, title, footer, children }) {
  const ref = useRef(null);
  useDismiss(open, onClose, ref);
  if (!open) return null;
  return createPortal(
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : "Details"} ref={ref}>
        <header className="drawer-head">
          <div style={{ minWidth: 0, flex: 1 }}>
            {eyebrow && <div className="eyebrow" style={{ marginBottom: 2 }}>{eyebrow}</div>}
            <h2>{title}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close panel">
            <Icon name="close" />
          </button>
        </header>
        <div className="drawer-body">{children}</div>
        {footer && <footer className="drawer-foot">{footer}</footer>}
      </aside>
    </>,
    document.body,
  );
}

export function Modal({ open, onClose, title, eyebrow, children, footer }) {
  const ref = useRef(null);
  useDismiss(open, onClose, ref);
  if (!open) return null;
  return createPortal(
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal">
        <div className="modal-card" role="dialog" aria-modal="true" aria-label={title} ref={ref}>
          <header className="drawer-head">
            <div style={{ minWidth: 0, flex: 1 }}>
              {eyebrow && <div className="eyebrow" style={{ marginBottom: 2 }}>{eyebrow}</div>}
              <h2>{title}</h2>
            </div>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close dialog">
              <Icon name="close" />
            </button>
          </header>
          <div className="modal-body">{children}</div>
          {footer && <footer className="modal-foot">{footer}</footer>}
        </div>
      </div>
    </>,
    document.body,
  );
}
