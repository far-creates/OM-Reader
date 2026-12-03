import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The built workspace is served by Flask at /hub (see research/__init__.py). The build
// references assets relative to the page ("assets/index-*.js"), and a <base> tag added at
// build time points those paths at /hub/ when the page is served from the Flask app.
function hubBase() {
  return {
    name: "om-hub-base",
    apply: "build",
    transformIndexHtml(html) {
      return {
        html: html.replace(/"\.\/(assets\/)/g, '"$1'),
        tags: [{ tag: "base", attrs: { href: "/hub/" }, injectTo: "head-prepend" }],
      };
    },
  };
}

export default defineConfig({
  base: "",
  plugins: [react(), hubBase()],
  build: {
    outDir: "../static/hub",
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5173,
    proxy: { "/api": "http://127.0.0.1:8765" },
  },
});
