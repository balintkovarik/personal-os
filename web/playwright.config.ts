import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  use: {
    baseURL: "http://localhost:4173",
    browserName: "chromium",
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
  },
  // Local-only mode: the API proxy points at a closed port, so no server is found.
  testIgnore: ["server.spec.ts"],
  webServer: {
    command: "npm run build && npx vite preview --port 4173 --strictPort", port: 4173, reuseExistingServer: false, timeout: 120_000,
    env: { POS_API: "http://127.0.0.1:9" },
  },
});
