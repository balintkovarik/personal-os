import { defineConfig } from "@playwright/test";

// Runs the web app against the real API and a throwaway Postgres database (see scripts/e2e-server.sh).
// Needs POS_TEST_DATABASE_URL; run with `npm run e2e:server`.
export default defineConfig({
  testDir: "e2e",
  testMatch: "server.spec.ts",
  timeout: 30_000,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:8765",
    browserName: "chromium",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
  },
  webServer: {
    command: "npm run build && ../scripts/e2e-server.sh", url: "http://127.0.0.1:8765/api/health", reuseExistingServer: false, timeout: 180_000,
  },
});
