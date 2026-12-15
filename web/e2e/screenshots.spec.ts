// Captures key screens in light and dark mode into screenshots/ (git-ignored). Uses demo data only.
import { test } from "@playwright/test";

for (const scheme of ["light", "dark"] as const) {
  test(`screens (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    const shot = (name: string) => page.screenshot({ path: `screenshots/${scheme}-${name}.png` });
    await page.goto("/profile");
    await page.getByRole("button", { name: /Load demo data/ }).click();
    await shot("profile");
    await page.getByRole("link", { name: "Log" }).click();
    await shot("log");
    await page.getByRole("button", { name: "Start workout" }).click();
    await page.getByRole("button", { name: "Add Exercise" }).click();
    await shot("picker");
    await page.getByRole("button", { name: "Squat", exact: true }).first().click();
    await page.getByRole("button", { name: "Add Exercise" }).click();
    await page.getByRole("button", { name: "Bench Press", exact: true }).first().click();
    const bench = page.getByRole("article", { name: "Bench Press" });
    await bench.getByRole("button", { name: "Add Set" }).click();
    await bench.getByRole("button", { name: "Add Set" }).click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot("workout");
    await bench.getByRole("button", { name: /Set 2 weight/ }).click();
    await shot("keypad");
    await page.getByRole("button", { name: "Done" }).click();
    await bench.getByRole("button", { name: "Set 1 options" }).click();
    await shot("set-sheet");
    await page.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Workout options" }).click();
    await shot("menu");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Rest timer" }).click();
    await page.getByRole("button", { name: "1:30" }).click();
    await shot("timer");
    await page.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Minimise" }).click();
    await shot("log-active");
    await page.goto("/design");
    await page.screenshot({ path: `screenshots/${scheme}-design.png`, fullPage: true });
  });
}
