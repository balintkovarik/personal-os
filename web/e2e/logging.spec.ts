import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/profile");
  await page.getByRole("button", { name: /Load demo data/ }).click();
  await expect(page.getByText("Demo data loaded.")).toBeVisible();
  await page.getByRole("link", { name: "Log" }).click();
});

test("start a workout, add an exercise, log sets, finish", async ({ page }) => {
  await page.getByRole("button", { name: "Start workout" }).click();
  await page.getByRole("button", { name: "Empty workout" }).click();
  await page.getByRole("button", { name: "Add Exercise" }).click();
  await page.getByRole("button", { name: "Squat", exact: true }).first().click();

  // The exercise arrives with one set, prefilled from last time.
  const card = page.getByRole("article", { name: "Squat" });
  await expect(card.getByText(/Last time/)).toBeVisible();
  const weights = card.getByRole("button", { name: /weight in kg/ });
  await expect(weights).toHaveCount(1);
  const last = await weights.first().innerText();
  expect(Number(last)).toBeGreaterThan(0);

  // Logging another identical set is a single tap.
  await card.getByRole("button", { name: "Add Set" }).click();
  await expect(weights).toHaveCount(2);
  await expect(weights.nth(1)).toHaveText(last);

  // Change a weight with the keypad: first key replaces, then append, then Done.
  await weights.nth(1).click();
  const keypad = page.getByRole("group", { name: "Weight (kg) keypad" });
  for (const k of ["1", "0", "2"]) await keypad.getByRole("button", { name: k, exact: true }).click();
  await keypad.getByRole("button", { name: "Decimal point" }).click();
  await keypad.getByRole("button", { name: "5", exact: true }).click();
  await keypad.getByRole("button", { name: "Done" }).click();
  await expect(weights.nth(1)).toHaveText("102.5");

  // Reps: next-field navigation from weight goes to reps of the same set.
  await weights.nth(1).click();
  await page.getByRole("button", { name: "Next field" }).click();
  await page.getByRole("group", { name: "Reps keypad" }).getByRole("button", { name: "+1", exact: true }).click();
  await page.getByRole("button", { name: "Done" }).click();

  // Mark the first set as a warm-up via the set menu.
  await card.getByRole("button", { name: "Set 1 options" }).click();
  await page.getByRole("radio", { name: "Warm-up" }).click();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(card.getByTitle("Warm-up set")).toHaveText("W");

  await page.getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("heading", { name: "Log" })).toBeVisible();
  await expect(page.getByText("2× Squat")).toBeVisible();

  // Data survives a reload (stored on the device).
  await page.reload();
  await expect(page.getByText("2× Squat")).toBeVisible();
});

test("delete a workout asks for confirmation", async ({ page }) => {
  const cards = page.locator("main section button");
  await expect(cards.first()).toBeVisible();
  const before = await cards.count();
  expect(before).toBe(10);
  await cards.first().click();
  await page.getByRole("button", { name: "Workout options" }).click();
  await page.getByRole("menuitem", { name: "Delete workout" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("heading", { name: "Log" })).toBeVisible();
  await expect(cards).toHaveCount(before - 1);
});
