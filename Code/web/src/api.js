const handle = async (res) => {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
};

const send = (method, url, body) =>
  fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(handle);

export const api = {
  hubs: () => fetch("/api/research/hubs").then(handle),
  hub: (id) => fetch(`/api/research/hubs/${id}`).then(handle),
  createHub: (name) => send("POST", "/api/research/hubs", { name }),
  deleteHub: (id) => send("DELETE", `/api/research/hubs/${id}`),
  sample: () => send("POST", "/api/research/sample", {}),
  matrix: (id, job) =>
    fetch(`/api/research/hubs/${id}/matrix${job ? `?job=${job}` : ""}`).then(handle),
  addResource: (id, payload) => send("POST", `/api/research/hubs/${id}/resources`, payload),
  updateResource: (rid, payload) => send("PATCH", `/api/research/resources/${rid}`, payload),
  deleteResource: (rid) => send("DELETE", `/api/research/resources/${rid}`),
  saveTemplate: (id, payload) => send("PUT", `/api/research/hubs/${id}/template`, payload),
  run: (id) => send("POST", `/api/research/hubs/${id}/run`, {}),
  job: (jobId) => fetch(`/api/research/jobs/${jobId}`).then(handle),
  cancel: (jobId) => send("POST", `/api/research/jobs/${jobId}/cancel`, {}),
  updateCell: (cellId, payload) => send("PUT", `/api/research/cells/${cellId}`, payload),
  canvas: (id) => fetch(`/api/research/hubs/${id}/canvas`).then(handle),
  saveCanvas: (id, payload) => send("PUT", `/api/research/hubs/${id}/canvas`, payload),
  query: (sql) => send("POST", "/api/research/query", { sql }),
  schema: () => fetch("/api/research/schema").then(handle),
  stations: () => fetch("/api/research/stations").then(handle),
  addStation: (name, path) => send("POST", "/api/research/stations", { name, path }),
  deleteStation: (id) => send("DELETE", `/api/research/stations/${id}`),
  stationFiles: (id) => fetch(`/api/research/stations/${id}/files`).then(handle),
  pdfs: () => fetch("/api/research/pdfs").then(handle),
  memos: () => fetch("/api/research/memos").then(handle),
  pomodoroState: () => fetch("/api/pomodoro/state").then(handle),
  logPomodoro: (session) => send("POST", "/api/pomodoro/sessions", session),
  openReaderPath: (path) => send("POST", "/api/reader/open-path", { path }),
};

export async function addToCanvas(hubId, node) {
  const { canvas } = await api.canvas(hubId);
  const nodes = canvas.nodes || [];
  const next = {
    ...node,
    id: `n-${Math.random().toString(36).slice(2, 10)}`,
    x: 40 + ((nodes.length * 40) % 360),
    y: 40 + ((nodes.length * 70) % 320),
  };
  await api.saveCanvas(hubId, { nodes: [...nodes, next], edges: canvas.edges || [] });
  return next;
}
