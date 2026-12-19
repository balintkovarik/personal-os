// The web app wired to the server: sign in, pull imported workouts, push a new one. Synthetic data only.
import { expect, test, type Page } from "@playwright/test";

const USER = "e2e";
const PASSWORD = "e2e-test-password";

async function signIn(page: Page, password = PASSWORD) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.getByLabel("Username").fill(USER);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test.describe.configure({ mode: "serial" });

test("a wrong password is refused", async ({ page }) => {
  await signIn(page, "not-the-password");
  await expect(page.getByText(/wrong|incorrect|not match/i)).toBeVisible();
});

test("signing in pulls the workouts imported on the server", async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole("heading", { name: "Log" })).toBeVisible();
  await expect(page.getByText("Day A").first()).toBeVisible();
  await page.goto("/profile");
  await expect(page.getByText(/Synced/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
});

test("a workout logged in the app reaches the server and another device", async ({ page, browser }) => {
  await signIn(page);
  await page.getByRole("button", { name: "Start workout" }).click();
  const empty = page.getByRole("button", { name: "Empty workout" });
  if (await empty.isVisible().catch(() => false)) await empty.click();
  await page.getByLabel("Workout name").fill("Server sync check");
  await page.getByRole("button", { name: "Add Exercise" }).click();
  await page.getByLabel("Search exercises").fill("Bench");
  await page.getByRole("button", { name: "Bench Press", exact: true }).click();
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("heading", { name: "Log" })).toBeVisible();
  await page.getByRole("link", { name: "Profile" }).click();
  await page.getByRole("button", { name: "Sync now" }).click();
  // The server has the finished workout (asked with this device's session cookie).
  await expect.poll(async () => {
    const r = await page.request.post("/api/sync", { data: { since: 0, changes: [] } });
    const { changes } = await r.json() as { changes: { kind: string; data?: { name?: string; endedAt?: string } }[] };
    return changes.some((c) => c.kind === "workout" && c.data?.name === "Server sync check" && !!c.data.endedAt);
  }).toBe(true);

  // A second device (fresh browser storage) sees it after signing in.
  const other = await (await browser.newContext({ baseURL: test.info().project.use.baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: "block" })).newPage();
  await signIn(other);
  await expect(other.getByRole("button", { name: /Server sync check/ })).toHaveCount(1);

  // Signing out removes the local copy but not the server's.
  await page.getByRole("button", { name: "Sign out" }).first().click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await signIn(page);
  await expect(page.getByRole("button", { name: /Server sync check/ })).toHaveCount(1);
});

test("a run file is read on the server, matched to its plan, saved once and compared", async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole("heading", { name: "Log" })).toBeVisible();
  // A plan for the day of the synthetic file (2026-03-03).
  await page.goto("/routines");
  await page.getByRole("button", { name: "New routine or run plan" }).click();
  await page.getByRole("menuitem", { name: "New run plan" }).click();
  await page.getByLabel("Plan name").fill("Upload check");
  await page.getByLabel("Run type").selectOption("intervals");
  await page.getByLabel("Planned date").fill("2026-03-03");

  await page.goto("/runs/new");
  await page.getByLabel("Run file").setInputFiles("../tests/fixtures/intervals.fit");
  const found = page.getByTestId("found");
  await expect(found).toContainText("4.4 km");
  await expect(found).toContainText("10"); // laps
  await expect(found).toContainText("FIT");
  await expect(page.getByLabel("Plan for this run")).toContainText("Upload check");
  await expect(page.getByLabel("Plan for this run")).toHaveValue(/.+/); // the proposed plan is selected
  await page.getByRole("button", { name: "Save run" }).click();
  await expect(page.getByText("Plan vs actual").first()).toBeVisible();
  await expect(page.getByText("Only this summary is stored")).toBeVisible();

  // The same file again is recognised and not saved twice.
  await page.goto("/runs/new");
  await page.getByLabel("Run file").setInputFiles("../tests/fixtures/intervals.fit");
  await expect(page.getByText("already imported")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save run" })).toHaveCount(0);

  // A broken file is refused with a message.
  await page.getByLabel("Run file").setInputFiles("../tests/fixtures/truncated.fit");
  await expect(page.getByRole("alert")).toContainText("damaged or cut off");

  // The run reached the server, without any coordinates.
  await page.goto("/profile");
  await page.getByRole("button", { name: "Sync now" }).click();
  await expect.poll(async () => {
    const r = await page.request.post("/api/sync", { data: { since: 0, changes: [] } });
    const { changes } = await r.json() as { changes: { kind: string; data?: Record<string, unknown> }[] };
    const run = changes.find((c) => c.kind === "run");
    return run ? JSON.stringify(run.data) : "";
  }).toMatch(/"source":"fit"/);
  const r = await page.request.post("/api/sync", { data: { since: 0, changes: [] } });
  const { changes } = await r.json() as { changes: { kind: string }[] };
  const text = JSON.stringify(changes.filter((c) => c.kind === "run" || c.kind === "runPlan"));
  expect(text).not.toMatch(/12\.345|45\.678|"lat"|"lon"|latitude|longitude|position/);
});
