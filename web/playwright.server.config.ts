import { defineConfig } from "@playwright/test";

const PORT = process.env.POS_E2E_PORT ?? "8765";

// Runs the web app against the real API and a throwaway Postgres database (see scripts/e2e-server.sh).
// Needs POS_TEST_DATABASE_URL; run with `npm run e2e:server`.
export default defineConfig({
  testDir: "e2e",
  testMatch: "server.spec.ts",
  timeout: 30_000,
  workers: 1,
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    browserName: "chromium",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
  },
  webServer: {
    command: "npm run build && ../scripts/e2e-server.sh", url: `http://127.0.0.1:${PORT}/api/health`, reuseExistingServer: false, timeout: 180_000,
  },
});
