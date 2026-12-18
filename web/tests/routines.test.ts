import { describe, expect, it } from "vitest";
import type { Routine, Workout } from "../src/data/types";
import * as ops from "../src/domain/workout";

const set = (weightKg: number, reps: number, type: "normal" | "warmup" = "normal") => ({ id: Math.random().toString(), type, weightKg, reps });
const wo = (id: string, iso: string, routineId: string | undefined, sets: ReturnType<typeof set>[]): Workout =>
  ({ id, name: id, startedAt: iso, endedAt: iso, bodyweightKg: null, updatedAt: iso, routineId, blocks: [{ id: `${id}b`, exerciseId: "bench", sets }] });

const routine: Routine = {
  id: "r1", name: "Heavy", targetMode: "latest", position: 0, updatedAt: "2026-01-01T00:00:00Z",
  exercises: [{ id: "x", exerciseId: "bench", warmupSets: 1, sets: 2 }],
};

describe("routines", () => {
  const heavy = wo("heavy", "2026-01-01T10:00:00Z", "r1", [set(40, 10, "warmup"), set(100, 3), set(100, 3)]);
  const light = wo("light", "2026-01-03T10:00:00Z", "r2", [set(70, 10), set(70, 10)]);

  it("starts a workout prefilled from the latest performance", () => {
    const w = ops.startRoutine(routine, [heavy, light], new Date("2026-01-05T10:00:00Z"));
    expect(w.routineId).toBe("r1");
    expect(w.blocks[0].sets.map((s) => [s.type, s.weightKg, s.reps])).toEqual([["warmup", null, null], ["normal", 70, 10], ["normal", 70, 10]]);
  });

  it("uses the same routine's last workout with By Routine targets", () => {
    const w = ops.startRoutine({ ...routine, targetMode: "routine" }, [heavy, light], new Date("2026-01-05T10:00:00Z"));
    expect(w.blocks[0].sets.map((s) => [s.type, s.weightKg, s.reps])).toEqual([["warmup", 40, 10], ["normal", 100, 3], ["normal", 100, 3]]);
  });

  it("saves a workout as a routine with warm-up and set counts", () => {
    const r = ops.routineFromWorkout(heavy, 3);
    expect(r.exercises).toMatchObject([{ exerciseId: "bench", warmupSets: 1, sets: 2 }]);
    expect(r.position).toBe(3);
    const copy = ops.duplicateRoutine(r, 4);
    expect(copy.id).not.toBe(r.id);
    expect(copy.exercises[0].id).not.toBe(r.exercises[0].id);
  });

  it("links and unlinks supersets, and groups neighbouring blocks", () => {
    let w = ops.addBlock(ops.addBlock(ops.addBlock(ops.createWorkout(), "a"), "b"), "c");
    w = ops.linkSuperset(w, w.blocks[0].id);
    expect(ops.groupBlocks(w.blocks).map((g) => g.length)).toEqual([2, 1]);
    w = ops.linkSuperset(w, w.blocks[1].id);
    expect(ops.groupBlocks(w.blocks).map((g) => g.length)).toEqual([3]);
    w = ops.unlinkSuperset(w, w.blocks[2].id);
    w = ops.unlinkSuperset(w, w.blocks[1].id);
    expect(w.blocks.every((b) => !b.supersetId)).toBe(true);
  });

  it("repeats a workout with exact or latest values", () => {
    const later = wo("later", "2026-01-04T10:00:00Z", "r1", [set(105, 3)]);
    const exact = ops.repeatWorkout(heavy, new Date("2026-01-05T10:00:00Z"), "exact");
    expect(exact.blocks[0].sets.map((s) => s.weightKg)).toEqual([40, 100, 100]);
    const latest = ops.repeatWorkout(heavy, new Date("2026-01-05T10:00:00Z"), "latest", [heavy, later]);
    expect(latest.blocks[0].sets.map((s) => s.weightKg)).toEqual([40, 105, 105]);
  });
});

describe("prefilled sets", () => {
  const prior = wo("prior", "2026-01-01T10:00:00Z", "r1", [set(40, 10, "warmup"), set(100, 3), set(100, 3)]);
  it("marks sets copied from last time and clears the mark when a set is edited", () => {
    const w = ops.startRoutine(routine, [prior], new Date("2026-01-05T10:00:00Z"));
    const sets = w.blocks[0].sets;
    expect(sets.every((x) => x.prefilled === true)).toBe(true);
    const edited = ops.updateSet(w, w.blocks[0].id, sets[1].id, { reps: 4, prefilled: undefined });
    expect(edited.blocks[0].sets[1].prefilled).toBeUndefined();
    expect(edited.blocks[0].sets[2].prefilled).toBe(true);
  });
  it("does not mark sets when there is nothing to copy", () => {
    const w = ops.startRoutine(routine, [], new Date("2026-01-05T10:00:00Z"));
    expect(w.blocks[0].sets.some((x) => x.prefilled)).toBe(false);
  });
  it("marks a set added by repeating the previous one", () => {
    const w = ops.startRoutine(routine, [prior], new Date("2026-01-05T10:00:00Z"));
    const more = ops.addSet(w, w.blocks[0].id, { weightKg: 100, reps: 3 }, "normal", true);
    expect(more.blocks[0].sets.at(-1)?.prefilled).toBe(true);
    expect(ops.addSet(w, w.blocks[0].id, { weightKg: 100, reps: 3 }).blocks[0].sets.at(-1)?.prefilled).toBeUndefined();
  });
});

describe("finishing a workout", () => {
  const prior = wo("prior", "2026-01-01T10:00:00Z", "r1", [set(40, 10, "warmup"), set(100, 3), set(100, 3)]);
  it("keeps only the confirmed sets and drops exercises left empty", () => {
    const w = ops.startRoutine(routine, [prior], new Date("2026-01-05T10:00:00Z"));
    const b = w.blocks[0];
    const confirmed = ops.updateSet(w, b.id, b.sets[1].id, { reps: 4, prefilled: undefined });
    const done = ops.finishWorkout(confirmed, new Date("2026-01-05T11:00:00Z"));
    expect(done.blocks[0].sets.map((s) => s.reps)).toEqual([4]);
    expect(done.endedAt).toBe("2026-01-05T11:00:00.000Z");
    const none = ops.finishWorkout(w);
    expect(none.blocks).toEqual([]);
  });
});
