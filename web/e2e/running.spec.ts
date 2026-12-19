// Run plans and results on made-up demo data: build a plan with a repeat block, add a result by hand, read plan vs actual.
// Also captures light and dark screenshots of the new screens into screenshots/ (git-ignored).
import { expect, test, type Page } from "@playwright/test";

async function demo(page: Page) {
  await page.goto("/profile");
  await page.getByRole("button", { name: /Load demo data/ }).click();
  await expect(page.getByText("Demo data loaded.")).toBeVisible();
}

test("create a plan with a repeat block, add the result by hand and compare", async ({ page }) => {
  await demo(page);
  await page.getByRole("link", { name: "Routines" }).click();
  await expect(page.getByRole("button", { name: /6 x 400 m/ })).toBeVisible(); // demo run plan, with its run icon row
  await page.getByRole("button", { name: "New routine or run plan" }).click();
  await page.getByRole("menuitem", { name: "New run plan" }).click();
  await page.getByLabel("Plan name").fill("Track night");
  await page.getByLabel("Run type").selectOption("intervals");
  await page.getByLabel("Planned date").fill(await page.evaluate(() => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Budapest" }).format(new Date())));

  // The default 5 km step becomes a 15 min warm-up.
  await page.getByRole("button", { name: /5 km run/ }).click();
  await page.getByLabel("Type", { exact: true }).selectOption("warmup");
  await page.getByRole("radio", { name: "Time" }).click();
  await page.getByLabel("Duration").fill("15:00");
  await page.getByRole("button", { name: "Done" }).click();

  // A repeat block: 6 x (400 m at 4:15-4:25 + 90 s jog).
  await page.getByRole("button", { name: "Add repeat block" }).click();
  await page.getByRole("button", { name: "More repetitions" }).click();
  await page.getByRole("button", { name: "More repetitions" }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText("Repeat 6×")).toBeVisible();
  await page.getByRole("button", { name: /400 m run/ }).click();
  await page.getByLabel("Target").selectOption("pace");
  await page.getByLabel("Fast pace per km").fill("4:15");
  await page.getByLabel("Slow pace per km").fill("4:25");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("button", { name: /400 m run at 4:15-4:25\/km/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /1:30 recovery/ })).toBeVisible();

  // A step the server would refuse is stopped in the form.
  await page.getByRole("button", { name: /400 m run/ }).click();
  await page.getByLabel("Fast pace per km").fill("4:40");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("alert")).toContainText("fast pace must be quicker");
  await page.getByLabel("Fast pace per km").fill("4:15");
  await page.getByRole("button", { name: "Done" }).click();

  // Today's plan shows on the Log tab with its steps.
  await page.goto("/");
  const card = page.getByTestId("today-run").filter({ hasText: "Track night" });
  await expect(card).toContainText("6 x [400 m run at 4:15-4:25/km; 1:30 recovery]");
  await card.getByRole("button", { name: "Add the result" }).click();

  await page.getByRole("radio", { name: "By hand" }).click();
  await page.getByLabel("Distance (km)").fill("4.4");
  await page.getByLabel("Time", { exact: true }).fill("27:30");
  await page.getByLabel("Average heart rate").fill("152");
  await expect(page.getByLabel("Plan for this run")).toContainText("Track night");
  await page.getByRole("button", { name: "Save run" }).click();

  const cmp = page.getByTestId("plan-vs-actual");
  await expect(cmp).toContainText("Track night");
  await expect(page.getByText("Plan vs actual").first()).toBeVisible();
  await expect(page.getByText("Distance", { exact: true }).first()).toBeVisible();
  // Detach and re-link by hand.
  await page.getByRole("button", { name: "Run options" }).click();
  await page.getByRole("menuitem", { name: "Detach from plan" }).click();
  await expect(page.getByRole("button", { name: /Unplanned run/ })).toBeVisible();
  await expect(page.getByText("Suggested: Track night")).toBeVisible();
  await page.getByRole("button", { name: "Attach to this plan" }).click();
  await expect(page.getByTestId("plan-vs-actual")).toBeVisible();
});

test("demo run: plan vs actual with a status and a step-by-step view", async ({ page }) => {
  await demo(page);
  await page.goto("/");
  await page.getByRole("button", { name: /6 x 400 m/ }).click();
  const cmp = page.getByTestId("plan-vs-actual");
  await expect(cmp).toContainText("6 x [400 m run at 4:15-4:25/km; 1:30 recovery]");
  await expect(page.getByText("Step by step")).toBeVisible();
  await expect(page.getByText(/Slower/).first()).toBeVisible(); // the last rep was slower than the first five
  await expect(page.getByText("Only this summary is stored")).toHaveCount(0); // manual run: nothing was discarded
});

test("a run without a plan is saved as unplanned, and a bad form is not saved", async ({ page }) => {
  await demo(page);
  await page.goto("/runs/new");
  await page.getByRole("radio", { name: "By hand" }).click();
  await page.getByLabel("Date").fill("2026-02-01");
  await page.getByLabel("Distance (km)").fill("3");
  await page.getByLabel("Time", { exact: true }).fill("abc");
  await expect(page.getByRole("alert")).toContainText("Enter the time");
  await expect(page.getByRole("button", { name: "Save run" })).toHaveCount(0);
  await page.getByLabel("Time", { exact: true }).fill("20:00");
  await expect(page.getByLabel("Plan for this run")).toHaveValue("");
  await page.getByRole("button", { name: "Save run" }).click();
  await expect(page.getByRole("button", { name: /Unplanned run/ })).toBeVisible();
});

test("settings keep heart rates and time zone", async ({ page }) => {
  await page.goto("/settings");
  await page.getByLabel("Max heart rate").fill("190");
  await page.getByLabel("Time zone").fill("Not a zone");
  await expect(page.getByText("not a time zone name")).toBeVisible();
  await page.getByLabel("Time zone").fill("Europe/London");
  await page.reload();
  await expect(page.getByLabel("Max heart rate")).toHaveValue("190");
  await expect(page.getByLabel("Time zone")).toHaveValue("Europe/London");
});

for (const scheme of ["light", "dark"] as const) {
  test(`running screens (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    const shot = (name: string, full = false) => page.screenshot({ path: `screenshots/${scheme}-run-${name}.png`, fullPage: full });
    await demo(page);
    await page.goto("/");
    await shot("log");
    await page.getByRole("button", { name: "Calendar" }).click();
    await shot("calendar");
    await page.getByRole("button", { name: "Close" }).click();
    await page.getByRole("link", { name: "Routines" }).click();
    await shot("routines");
    await page.getByRole("button", { name: /6 x 400 m/ }).click();
    await shot("plan", true);
    await page.getByRole("button", { name: /400 m run at/ }).first().click();
    await shot("step-sheet");
    await page.getByRole("button", { name: "Close" }).click();
    await page.goto("/");
    await page.getByRole("button", { name: /6 x 400 m/ }).click();
    await shot("detail", true);
    await page.goto("/runs/new");
    await shot("new-file");
    await page.getByRole("radio", { name: "By hand" }).click();
    await shot("new-manual");
    await page.goto("/settings");
    await shot("settings", true);
  });
}
