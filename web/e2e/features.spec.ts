import { expect, test, type Page } from "@playwright/test";

async function demo(page: Page) {
  await page.goto("/profile");
  await page.getByRole("button", { name: /Load demo data/ }).click();
  await expect(page.getByText("Demo data loaded.")).toBeVisible();
}

test("routines: create, plan sets, start a workout prefilled from last time", async ({ page }) => {
  await demo(page);
  await page.getByRole("link", { name: "Routines" }).click();
  await expect(page.getByRole("button", { name: /Day A/ })).toBeVisible();
  await page.getByRole("button", { name: "New routine or run plan" }).click();
  await page.getByRole("menuitem", { name: "New routine" }).click();
  await page.getByLabel("Routine name").fill("Push");
  await page.getByRole("button", { name: "Add Exercise" }).click();
  await page.getByRole("button", { name: "Bench Press", exact: true }).first().click();
  await expect(page.getByText("3 Sets")).toBeVisible();

  // One warm-up, four working sets.
  await page.getByRole("button", { name: /Bench Press/ }).click();
  await page.getByRole("button", { name: "More warm-up sets" }).click();
  await page.getByRole("button", { name: "More sets" }).click();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.getByText("1 warm-up + 4 Sets")).toBeVisible();

  await page.getByRole("button", { name: "Start this Workout" }).click();
  const card = page.getByRole("article", { name: "Bench Press" });
  await expect(card.getByTitle("Warm-up set")).toHaveCount(1);
  await expect(card.getByRole("button", { name: /weight in kg/ })).toHaveCount(5);
  // Working sets are prefilled from the last Bench Press in the demo data.
  await expect(card.getByRole("button", { name: "Set 1 weight in kg" })).not.toHaveText("–");
  await expect(page.getByLabel("Workout name")).toHaveValue("Push");
});

test("save a workout as a routine and repeat it", async ({ page }) => {
  await demo(page);
  await page.getByRole("link", { name: "Log" }).click();
  await page.locator("main section button").first().click();
  await page.getByRole("button", { name: "Workout options" }).click();
  await page.getByRole("menuitem", { name: "Save as routine" }).click();
  await expect(page.getByRole("button", { name: "Start this Workout" })).toBeVisible();
  await expect(page.getByText(/Sets/).first()).toBeVisible();
});

test("supersets: add two exercises as a superset", async ({ page }) => {
  await demo(page);
  await page.getByRole("link", { name: "Log" }).click();
  await page.getByRole("button", { name: "Start workout" }).click();
  await page.getByRole("button", { name: "Empty workout" }).click();
  await page.getByRole("button", { name: "Add Exercise" }).click();
  await page.getByRole("radio", { name: "Superset" }).click();
  const search = page.getByLabel("Search exercises");
  await search.fill("Dumbbell Curl");
  await page.getByRole("button", { name: "Dumbbell Curl", exact: true }).click();
  await search.fill("Triceps");
  await page.getByRole("button", { name: "Triceps Extension", exact: true }).click();
  await page.getByRole("button", { name: "Add superset (2)" }).click();
  const group = page.getByRole("region", { name: "Superset" });
  await expect(group.getByRole("article")).toHaveCount(2);
  // Undo from the exercise menu.
  await page.getByRole("button", { name: "Dumbbell Curl options" }).click();
  await page.getByRole("button", { name: "Remove from superset" }).click();
  await expect(page.getByRole("region", { name: "Superset" })).toHaveCount(0);
});

test("statistics: exercise history, charts and records", async ({ page }) => {
  await demo(page);
  await page.getByRole("link", { name: "Statistics" }).click();
  await expect(page.getByText("All workouts")).toBeVisible();
  await expect(page.getByRole("img", { name: /Workouts per period/ })).toBeVisible();
  await page.getByRole("button", { name: /^Squat/ }).click();
  await expect(page.getByRole("heading", { name: "Squat" })).toBeVisible();
  await expect(page.getByText("Day A").first()).toBeVisible();
  await page.getByRole("radio", { name: "Charts" }).click();
  await expect(page.getByRole("img", { name: /Estimated 1RM of Squat/ })).toBeVisible();
  await page.getByRole("radio", { name: "Records" }).click();
  await expect(page.getByText("Heaviest weight")).toBeVisible();
  await expect(page.getByText("Best weight for each rep count")).toBeVisible();
});

test("insights from inside a workout", async ({ page }) => {
  await demo(page);
  await page.getByRole("link", { name: "Log" }).click();
  await page.locator("main section button").first().click();
  const first = page.getByRole("article").first();
  await first.getByRole("button", { name: /personal records/ }).click();
  await expect(page.getByRole("dialog").getByText("Heaviest weight")).toBeVisible();
});

test("settings: pounds change what is shown, not what is stored", async ({ page }) => {
  await demo(page);
  await page.goto("/settings");
  await page.getByRole("radio", { name: "Pounds (lb)" }).click();
  await expect(page.getByRole("radio", { name: "Pounds (lb)" })).toBeChecked();
  await page.goto("/");
  await page.locator("main section button").first().click();
  const weight = page.getByRole("button", { name: /Set 1 weight in lb/ }).first();
  await expect(weight).toBeVisible();
  const lb = Number(await weight.innerText());
  expect(lb).toBeGreaterThan(100);
});

test("exercises and categories can be edited", async ({ page }) => {
  await demo(page);
  await page.goto("/categories");
  await page.getByRole("button", { name: "New category" }).click();
  await page.getByLabel("Category name").fill("Grip");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: /^Grip/ })).toBeVisible();

  await page.goto("/exercises");
  await page.getByRole("button", { name: "New exercise" }).click();
  await page.getByLabel("Exercise name").fill("Plank");
  await page.getByRole("button", { name: /Strength training/ }).click();
  await page.getByRole("button", { name: /^Duration/ }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: /^Plank/ })).toBeVisible();

  // A duration exercise logs time only.
  await page.goto("/");
  await page.getByRole("button", { name: "Start workout" }).click();
  await page.getByRole("button", { name: "Empty workout" }).click();
  await page.getByRole("button", { name: "Add Exercise" }).click();
  await page.getByLabel("Search exercises").fill("Plank");
  await page.getByRole("button", { name: "Plank", exact: true }).click();
  const card = page.getByRole("article", { name: "Plank" });
  await card.getByRole("button", { name: /time in minutes/ }).click();
  const pad = page.getByRole("group", { name: "Time (minutes) keypad" });
  await pad.getByRole("button", { name: "1", exact: true }).click();
  await pad.getByRole("button", { name: "Decimal point" }).click();
  await pad.getByRole("button", { name: "5", exact: true }).click();
  await pad.getByRole("button", { name: "Done" }).click();
  await expect(card.getByRole("button", { name: /time in minutes/ })).toHaveText("1:30");
});

test("log: calendar and deleting several workouts", async ({ page }) => {
  await demo(page);
  await page.getByRole("link", { name: "Log" }).click();
  await page.getByRole("button", { name: "Calendar" }).click();
  await expect(page.getByText(/workouts? this month/)).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Edit" }).click();
  const cards = page.locator("main section button");
  await cards.nth(0).click();
  await cards.nth(1).click();
  await page.getByRole("button", { name: "Delete (2)" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(cards).toHaveCount(8);
});

test("calculators", async ({ page }) => {
  await page.goto("/tools");
  await page.getByLabel("Weight (kg)").fill("100");
  await page.getByLabel("Reps").fill("5");
  await expect(page.getByText("116.7 kg").first()).toBeVisible();
  await page.getByRole("radio", { name: "Plates" }).click();
  await expect(page.getByText("25 + 15")).toBeVisible();
});
