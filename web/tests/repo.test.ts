import { beforeEach, describe, expect, it } from "vitest";
import { TrainingDB } from "../src/data/db";
import { demoData } from "../src/data/demo";
import { activeWorkout, clearAll, exportFile, importFile, isExportFile, putWorkout, updateWorkout } from "../src/data/repo";
import { addBlock, createWorkout } from "../src/domain/workout";

let db: TrainingDB;
beforeEach(async () => {
  db = new TrainingDB(`test-${Math.random()}`);
  await clearAll(db);
});

describe("repository", () => {
  it("imports, re-imports without duplicates, and exports the same data", async () => {
    const data = demoData(new Date("2026-12-15T12:00:00Z"));
    await importFile(data, db);
    await importFile(data, db);
    expect(await db.workouts.count()).toBe(data.workouts.length);
    const out = await exportFile(db);
    expect(isExportFile(out)).toBe(true);
    expect(out.workouts.map((w) => w.id).sort()).toEqual(data.workouts.map((w) => w.id).sort());
  });

  it("finds the workout in progress and updates it in a transaction", async () => {
    await importFile(demoData(), db);
    expect(await activeWorkout(db)).toBeUndefined();
    const w = createWorkout();
    await putWorkout(w, db);
    await updateWorkout(w.id, (x) => addBlock(x, "squat"), db);
    const active = await activeWorkout(db);
    expect(active?.id).toBe(w.id);
    expect(active?.blocks).toHaveLength(1);
  });

  it("rejects files that are not training exports", () => {
    expect(isExportFile({ format: "something-else" })).toBe(false);
  });
});
