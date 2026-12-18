import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg", "apple-touch-icon.png"],
      manifest: {
        name: "Personal OS",
        short_name: "Training",
        description: "Personal training log",
        display: "standalone",
        start_url: "/",
        background_color: "#ffffff",
        theme_color: "#ffffff",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icon.svg", sizes: "any", type: "image/svg+xml" },
        ],
      },
      // The API is never cached or answered with the app shell.
      // The service worker must not answer these navigations with the app shell: they belong to the server
      // (OAuth sign-in for the Claude connector, MCP, API).
      workbox: {
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//, /^\/oauth\//, /^\/authorize/, /^\/register/, /^\/token/, /^\/revoke/, /^\/mcp/, /^\/\.well-known\//],
      },
    }),
  ],
  // `npm run dev` talks to `uv run pos serve` (port 8000) when it runs; without it the app is local-only.
  server: { proxy: { "/api": { target: process.env.POS_API ?? "http://127.0.0.1:8000", changeOrigin: false } } },
  preview: { proxy: { "/api": { target: process.env.POS_API ?? "http://127.0.0.1:8000", changeOrigin: false } } },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup.ts"],
  },
});
