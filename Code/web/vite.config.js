import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The built workspace is served by Flask at /hub (see research/__init__.py), so assets
// are rooted there and the build lands inside the app's static folder.
export default defineConfig({
  base: "/hub/",
  plugins: [react()],
  build: {
    outDir: "../static/hub",
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5173,
    proxy: { "/api": "http://127.0.0.1:3000" },
  },
});
