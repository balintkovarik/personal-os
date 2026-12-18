import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { TrainingDB } from "../src/data/db";
import { demoData } from "../src/data/demo";
import {
  activeWorkout, clearAll, createCategory, createExercise, deleteCategory, deleteExercise, exportFile, importFile, isExportFile,
  putWorkout, saveSettings, getSettings, transferExercise, updateWorkout,
} from "../src/data/repo";
import { applyChanges } from "../src/data/sync";
import { addBlock, addSet, createWorkout, startRoutine } from "../src/domain/workout";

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
    expect(out.version).toBe(2);
    expect(out.routines).toHaveLength(2);
    expect(out.workouts.map((w) => w.id).sort()).toEqual(data.workouts.map((w) => w.id).sort());
  });

  it("reads version 1 files from `pos export` and creates missing categories", async () => {
    await importFile({
      format: "personal-os/training", version: 1, exportedAt: "x",
      exercises: [{ id: "dip", name: "Dip", category: "triceps", isBodyweight: true } as never, { id: "x", name: "X", category: "forearms", isBodyweight: false } as never],
      workouts: [],
    }, db);
    expect((await db.exercises.get("dip"))?.type).toBe("bodyweight_reps");
    expect((await db.categories.get("forearms"))?.name).toBe("forearms");
  });

  it("queues changes for the server, but never demo data", async () => {
    await importFile(demoData(), db, false);
    expect(await db.pending.count()).toBe(0);
    const w = createWorkout();
    await putWorkout(w, db);
    await updateWorkout(w.id, (x) => addBlock(x, "squat"), db);
    expect(await db.pending.toArray()).toMatchObject([{ kind: "workout", id: w.id, deleted: false }]);
    expect((await activeWorkout(db))?.id).toBe(w.id);
  });

  it("transfers an exercise's history and deletes exercises with their sets", async () => {
    const a = await createExercise("Bench", "chest", "weight_reps", db);
    const b = await createExercise("Bench Press", "chest", "weight_reps", db);
    let w = addBlock(createWorkout(), a.id);
    w = addSet(w, w.blocks[0].id, { weightKg: 80, reps: 5 });
    await putWorkout(w, db);
    await transferExercise(a.id, b.id, db);
    expect((await db.workouts.get(w.id))?.blocks[0].exerciseId).toBe(b.id);
    expect(await db.exercises.get(a.id)).toBeUndefined();
    expect(await db.pending.get(`exercise:${a.id}`)).toMatchObject({ deleted: true });
    await deleteExercise(b.id, db);
    expect((await db.workouts.get(w.id))?.blocks).toHaveLength(0);
  });

  it("moves exercises when their category is deleted", async () => {
    const c = await createCategory("Grip", db);
    const e = await createExercise("Farmer Walk", c.id, "weight_reps", db);
    await deleteCategory(c.id, "other", db);
    expect((await db.exercises.get(e.id))?.category).toBe("other");
    expect(await db.categories.get(c.id)).toBeUndefined();
  });

  it("stores settings with defaults", async () => {
    expect((await getSettings(db)).unit).toBe("kg");
    await saveSettings({ unit: "lb" }, db);
    expect((await getSettings(db)).unit).toBe("lb");
  });

  it("applies server changes except records edited locally in the meantime", async () => {
    await applyChanges([
      { kind: "exercise", id: "row", deleted: false, data: { id: "row", name: "Row", category: "back", isBodyweight: false } },
      { kind: "workout", id: "w1", deleted: false, data: { ...createWorkout(), id: "w1" } },
      { kind: "workout", id: "w2", deleted: false, data: { ...createWorkout(), id: "w2" } },
    ], new Set(["workout:w2"]), db);
    expect((await db.exercises.get("row"))?.type).toBe("weight_reps");
    expect(await db.workouts.get("w1")).toBeDefined();
    expect(await db.workouts.get("w2")).toBeUndefined();
    await applyChanges([{ kind: "workout", id: "w1", deleted: true }], new Set(), db);
    expect(await db.workouts.get("w1")).toBeUndefined();
  });

  it("shows workouts and routines written by the MCP write tools (same shape as any synced record)", async () => {
    // Exactly what POST /api/sync returns for records made by create_workouts / create_routines.
    const exercise = { id: "squat", name: "Squat", category: "legs", type: "weight_reps", isBodyweight: false };
    await applyChanges([
      { kind: "exercise", id: "squat", deleted: false, data: exercise },
      { kind: "workout", id: "mcp-1", deleted: false, data: {
        id: "mcp-1", name: "Push", startedAt: "2026-03-02T08:00:00.000Z", endedAt: "2026-03-02T09:00:00.000Z", bodyweightKg: null,
        blocks: [{ id: "mcp-1-b0", exerciseId: "squat", note: "belt", supersetId: "mcp-1-ss-a", sets: [
          { id: "mcp-1-b0-s0", type: "warmup", weightKg: 60, reps: 8 }, { id: "mcp-1-b0-s1", type: "normal", weightKg: 100, reps: 5, rpe: 8 }] }],
        updatedAt: "2026-12-18T10:00:00.000Z" } },
      { kind: "routine", id: "mcp-r1", deleted: false, data: {
        id: "mcp-r1", name: "Legs", targetMode: "latest", position: 0,
        exercises: [{ id: "mcp-r1-e0", exerciseId: "squat", warmupSets: 1, sets: 3, note: "5x5" }], updatedAt: "2026-12-18T10:00:00.000Z" } },
    ], new Set(), db);
    const w = await db.workouts.get("mcp-1");
    expect(w?.endedAt).toBe("2026-03-02T09:00:00.000Z");
    expect(w?.blocks[0].sets).toHaveLength(2);
    const r = await db.routines.get("mcp-r1");
    const started = startRoutine(r!, [w!], new Date("2026-12-18T12:00:00Z"));
    expect(started.blocks[0].exerciseId).toBe("squat");
    const out = await exportFile(db);
    expect(out.workouts.map((x) => x.id)).toContain("mcp-1");
    expect(out.routines?.map((x) => x.id)).toContain("mcp-r1");
    await applyChanges([{ kind: "workout", id: "mcp-1", deleted: true }, { kind: "routine", id: "mcp-r1", deleted: true }], new Set(), db);
    expect(await db.workouts.get("mcp-1")).toBeUndefined();
    expect(await db.routines.get("mcp-r1")).toBeUndefined();
  });

  it("rejects files that are not training exports", () => {
    expect(isExportFile({ format: "something-else" })).toBe(false);
  });
});
