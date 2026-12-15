import { describe, expect, it } from "vitest";
import type { Exercise, Workout, WorkoutSet } from "../src/data/types";
import { estimate1RM, exerciseRecords, exerciseSeries, movingAverage, prSetIds, setVolume, weekStreak, workoutVolume } from "../src/domain/stats";
import { oneRepMax, platesPerSide, repMaxTable, warmupSets } from "../src/domain/calculators";
import { fromDisplay, toDisplay } from "../src/domain/units";
import { workoutsToCsv } from "../src/domain/csv";

const squat: Exercise = { id: "squat", name: "Squat", category: "legs", type: "weight_reps", isBodyweight: false };
const pullUp: Exercise = { id: "pull-up", name: "Pull-Up", category: "back", type: "bodyweight_reps", isBodyweight: true, bodyweightFactor: 1 };
let n = 0;
const st = (weightKg: number | null, reps: number | null, type: WorkoutSet["type"] = "normal", extra: Partial<WorkoutSet> = {}): WorkoutSet => ({ id: `s${n++}`, type, weightKg, reps, ...extra });
const wo = (id: string, iso: string, exerciseId: string, sets: WorkoutSet[], bodyweightKg: number | null = null): Workout =>
  ({ id, name: id, startedAt: iso, endedAt: iso, bodyweightKg, updatedAt: iso, blocks: [{ id: `${id}-b`, exerciseId, sets }] });

describe("statistics", () => {
  it("estimates 1RM with Epley and ignores impossible inputs", () => {
    expect(estimate1RM(100, 1)).toBe(100);
    expect(estimate1RM(100, 5)).toBe(116.7);
    expect(estimate1RM(100, 0)).toBeNull();
    expect(estimate1RM(100, 20)).toBeNull();
  });

  it("counts bodyweight, single-arm work and skips warm-ups in volume", () => {
    expect(setVolume(st(10, 10), pullUp, 80)).toBe(900);
    expect(setVolume(st(20, 10), { ...squat, unilateral: true }, null)).toBe(400);
    const w = wo("a", "2026-01-01T10:00:00Z", "squat", [st(60, 5, "warmup"), st(100, 5), st(100, 5)]);
    expect(workoutVolume(w, new Map([["squat", squat]]))).toBe(1000);
  });

  it("finds records per rep count, keeping the first time a value was reached", () => {
    const ws = [
      wo("a", "2026-01-01T10:00:00Z", "squat", [st(100, 5), st(110, 3)]),
      wo("b", "2026-02-01T10:00:00Z", "squat", [st(100, 5), st(120, 1, "normal", { needsReview: true })]),
      wo("c", "2026-03-01T10:00:00Z", "squat", [st(105, 5), st(200, 1, "warmup")]),
    ];
    const r = exerciseRecords(ws, squat);
    expect(r.heaviest?.set.weightKg).toBe(110);
    expect(r.byReps.map((x) => [x.reps, x.entry.set.weightKg, x.entry.workout.id])).toEqual([[3, 110, "a"], [5, 105, "c"]]);
    expect(r.best1RM?.value).toBe(122.5);
    expect(r.bestSessionVolume?.workout.id).toBe("a"); // 500 + 330 beats 525
  });

  it("marks a set as a PR when nothing earlier had at least its weight and reps", () => {
    const a = wo("a", "2026-01-01T10:00:00Z", "squat", [st(100, 5)]);
    const b = wo("b", "2026-02-01T10:00:00Z", "squat", [st(100, 5), st(100, 6), st(90, 8), st(110, 1)]);
    const ids = prSetIds([a, b], b, squat);
    const marks = b.blocks[0].sets.map((s) => ids.has(s.id));
    expect(marks).toEqual([false, true, true, true]);
    expect(prSetIds([a], a, squat).size).toBe(0);
  });

  it("builds series by workout and by month, with a moving average", () => {
    const ws = [
      wo("a", "2026-01-05T10:00:00Z", "squat", [st(100, 5)]),
      wo("b", "2026-01-20T10:00:00Z", "squat", [st(100, 5), st(100, 5)]),
      wo("c", "2026-02-03T10:00:00Z", "squat", [st(110, 5)]),
    ];
    expect(exerciseSeries(ws, squat, "volume", "workout").map((p) => p.v)).toEqual([500, 1000, 550]);
    expect(exerciseSeries(ws, squat, "volume", "month").map((p) => p.v)).toEqual([1500, 550]);
    expect(exerciseSeries(ws, squat, "maxWeight", "month").map((p) => p.v)).toEqual([100, 110]);
    expect(movingAverage([{ t: 1, v: 1 }, { t: 2, v: 3 }], 2).map((p) => p.v)).toEqual([1, 2]);
  });

  it("counts a week streak up to this week or last week", () => {
    const now = Date.parse("2026-12-16T12:00:00Z");
    const ws = ["2026-12-08T10:00:00Z", "2026-12-01T10:00:00Z", "2026-11-17T10:00:00Z"].map((d, i) => wo(`w${i}`, d, "squat", [st(1, 1)]));
    expect(weekStreak(ws, now)).toBe(2);
  });
});

describe("calculators and units", () => {
  it("loads plates per side and reports what does not fit", () => {
    expect(platesPerSide(100, 20)).toEqual({ plates: [25, 15], rest: 0 });
    expect(platesPerSide(61, 20).rest).toBe(1);
    expect(platesPerSide(20, 20).plates).toEqual([]);
  });
  it("builds rep max tables and warm-ups below the working weight", () => {
    expect(oneRepMax(100, 5)).toBe(116.7);
    expect(repMaxTable(100)[0]).toEqual({ reps: 1, weight: 100, pct: 100 });
    const w = warmupSets(100);
    expect(w[0]).toEqual({ weight: 20, reps: 10 });
    expect(w.every((x) => x.weight < 100)).toBe(true);
  });
  it("converts pounds both ways", () => {
    expect(toDisplay(100, "lb")).toBe(220.5);
    expect(toDisplay(fromDisplay(225, "lb"), "lb")).toBe(225);
  });
  it("writes CSV in the RepCount layout", () => {
    const csv = workoutsToCsv([wo("a", "2026-01-05T10:00:00Z", "squat", [st(100, 5, "normal", { notes: 'say "hi"' })])], new Map([["squat", squat]]), new Map([["legs", "Legs"]]));
    const [head, row] = csv.trim().split("\n");
    expect(head.startsWith("Workout Start;Workout End;Exercise;Weight;Reps;Notes")).toBe(true);
    expect(row).toContain(';"Squat";100;5;"say ""hi""";');
  });
});
