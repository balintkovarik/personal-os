import { describe, expect, it } from "vitest";
import type { Workout } from "../src/data/types";
import * as ops from "../src/domain/workout";

const at = (iso: string, blocks: Workout["blocks"]): Workout => ({ id: iso, name: "W", startedAt: iso, endedAt: iso, bodyweightKg: null, blocks, updatedAt: iso });
const set = (weightKg: number, reps: number, type: "normal" | "warmup" = "normal") => ({ id: `${weightKg}-${reps}-${Math.random()}`, type, weightKg, reps });

describe("workout operations", () => {
  it("adds an exercise block and sets without mutating the original", () => {
    const w0 = ops.createWorkout(new Date("2026-12-15T17:00:00Z"));
    const w1 = ops.addBlock(w0, "squat");
    const w2 = ops.addSet(w1, w1.blocks[0].id, { weightKg: 100, reps: 5 });
    expect(w0.blocks).toHaveLength(0);
    expect(w2.blocks[0].sets).toMatchObject([{ type: "normal", weightKg: 100, reps: 5 }]);
  });

  it("copies a set once or several times, right after the original", () => {
    let w = ops.addBlock(ops.createWorkout(), "bench");
    const b = w.blocks[0].id;
    w = ops.addSet(w, b, { weightKg: 60, reps: 8 });
    w = ops.addSet(w, b, { weightKg: 70, reps: 5 });
    const first = w.blocks[0].sets[0].id;
    w = ops.copySet(w, b, first, 2);
    expect(w.blocks[0].sets.map((s) => s.weightKg)).toEqual([60, 60, 60, 70]);
    expect(new Set(w.blocks[0].sets.map((s) => s.id)).size).toBe(4);
  });

  it("moves blocks within bounds only", () => {
    let w = ops.addBlock(ops.addBlock(ops.createWorkout(), "a"), "b");
    const [a, b] = w.blocks;
    expect(ops.moveBlock(w, a.id, -1)).toBe(w);
    w = ops.moveBlock(w, a.id, 1);
    expect(w.blocks.map((x) => x.id)).toEqual([b.id, a.id]);
  });

  it("finds the latest earlier performance of an exercise", () => {
    const old = at("2026-12-01T17:00:00Z", [{ id: "1", exerciseId: "squat", sets: [set(90, 5)] }]);
    const recent = at("2026-12-08T17:00:00Z", [{ id: "2", exerciseId: "squat", sets: [set(95, 5), set(95, 5)] }]);
    const other = at("2026-12-10T17:00:00Z", [{ id: "3", exerciseId: "bench", sets: [set(60, 8)] }]);
    const later = at("2026-12-20T17:00:00Z", [{ id: "4", exerciseId: "squat", sets: [set(120, 1)] }]);
    const prev = ops.previousPerformance([later, old, other, recent], "squat", "2026-12-15T17:00:00Z");
    expect(prev?.workout.id).toBe(recent.id);
    expect(prev?.sets.map((s) => s.weightKg)).toEqual([95, 95]);
  });

  it("prefills a new set from this block, else from last time's first working set", () => {
    const block = { id: "b", exerciseId: "squat", sets: [] };
    expect(ops.nextSetValues(block, [set(40, 10, "warmup"), set(95, 5)])).toMatchObject({ weightKg: 95, reps: 5 });
    expect(ops.nextSetValues({ ...block, sets: [set(100, 3)] }, [set(95, 5)])).toMatchObject({ weightKg: 100, reps: 3 });
    expect(ops.nextSetValues(block, undefined)).toMatchObject({ weightKg: null, reps: null });
  });

  it("repeats a workout with fresh ids and no end time", () => {
    const src = at("2026-12-08T17:00:00Z", [{ id: "x", exerciseId: "squat", note: "belt", sets: [set(95, 5)] }]);
    const copy = ops.repeatWorkout(src, new Date("2026-12-15T17:00:00Z"));
    expect(copy.endedAt).toBeNull();
    expect(copy.blocks[0]).toMatchObject({ exerciseId: "squat", note: "belt" });
    expect(copy.blocks[0].id).not.toBe("x");
    expect(copy.blocks[0].sets[0]).toMatchObject({ weightKg: 95, reps: 5 });
  });
});
