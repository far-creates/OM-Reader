export function Icon({ name, size = 16, stroke = 1.7, ...rest }) {
  const paths = {
    grid: (
      <>
        <rect x="3" y="3" width="7" height="7" rx="1.2" />
        <rect x="14" y="3" width="7" height="7" rx="1.2" />
        <rect x="3" y="14" width="7" height="7" rx="1.2" />
        <rect x="14" y="14" width="7" height="7" rx="1.2" />
      </>
    ),
    graph: (
      <>
        <circle cx="6" cy="7" r="2.6" />
        <circle cx="18" cy="6" r="2.6" />
        <circle cx="12" cy="18" r="2.6" />
        <path d="M8.2 8.6 10.6 15.6M15.8 8.2 13.4 15.6M8.6 6.6h6.8" />
      </>
    ),
    terminal: (
      <>
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="m7 10 2.4 2.4L7 14.8M12.4 15.2H17" />
      </>
    ),
    sun: (
      <>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2.6v2M12 19.4v2M2.6 12h2M19.4 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4" />
      </>
    ),
    moon: <path d="M20 13.4A8 8 0 0 1 10.6 4a8 8 0 1 0 9.4 9.4Z" />,
    plus: <path d="M12 5v14M5 12h14" />,
    search: (
      <>
        <circle cx="11" cy="11" r="6.4" />
        <path d="m16 16 4 4" />
      </>
    ),
    close: <path d="m6 6 12 12M18 6 6 18" />,
    download: <path d="M12 4v11m0 0 4-4m-4 4-4-4M4 19h16" />,
    play: <path d="M7 4.8v14.4L19.5 12 7 4.8Z" />,
    stop: <rect x="6" y="6" width="12" height="12" rx="1.5" />,
    columns: (
      <>
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="M9 4v16M15 4v16" />
      </>
    ),
    external: <path d="M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />,
    check: <path d="m4.5 12.5 4.6 4.5L19.5 6.5" />,
    alert: (
      <>
        <path d="M12 3.6 21 19.4H3L12 3.6Z" />
        <path d="M12 9.6v4M12 16.4h.01" />
      </>
    ),
    trash: <path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13M10 11v6M14 11v6" />,
    zoomIn: (
      <>
        <circle cx="11" cy="11" r="6.4" />
        <path d="m16 16 4 4M11 8.6v4.8M8.6 11h4.8" />
      </>
    ),
    zoomOut: (
      <>
        <circle cx="11" cy="11" r="6.4" />
        <path d="m16 16 4 4M8.6 11h4.8" />
      </>
    ),
    link: <path d="M9.5 14.5 14.5 9.5M8 11l-1.6 1.6a3.6 3.6 0 0 0 5 5L13 16M16 13l1.6-1.6a3.6 3.6 0 0 0-5-5L11 8" />,
    file: (
      <>
        <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
        <path d="M14 3v5h5" />
      </>
    ),
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {paths[name] || null}
    </svg>
  );
}
