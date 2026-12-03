import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const API_PORT = 8765;

// Dev-only entry: serve the React app on 3000 and let Flask (started as a child) answer
// /api. Production: `npm run build` writes Code/static/hub and Flask serves it at /hub.
function flaskApi() {
  let child = null;
  return {
    name: "om-flask-api",
    configureServer(server) {
      const venv = process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python";
      const local = path.resolve(process.cwd(), venv);
      const python = process.env.PYTHON || (fs.existsSync(local) ? local : process.platform === "win32" ? "python" : "python3");
      child = spawn(python, ["Code/app.py", "--port", String(API_PORT), "--host", "127.0.0.1", "--no-browser"], {
        stdio: "inherit",
        env: { ...process.env, PYTHONUNBUFFERED: "1" },
      });
      child.on("exit", (code) => {
        if (code) server.config.logger.warn(`Flask API exited with code ${code}; /api will fail.`);
      });
      server.httpServer?.on("close", () => child?.kill());
    },
    closeBundle() {
      child?.kill();
    },
  };
}

export default defineConfig({
  root: "Code/web",
  plugins: [react(), flaskApi()],
  server: {
    port: 3000,
    host: true,
    allowedHosts: true,
    proxy: {
    "/api": `http://127.0.0.1:${API_PORT}`,
    "/reader": `http://127.0.0.1:${API_PORT}`,
    "/static": `http://127.0.0.1:${API_PORT}`,
  },
  },
});
