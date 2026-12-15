import { describe, expect, it } from "vitest";
import { demoExercises } from "../src/data/demo";
import type { Workout } from "../src/data/types";
import { defaultWorkoutName, formatClock, formatDuration, formatWeight, groupByMonth, workoutSummary } from "../src/domain/format";

describe("format", () => {
  it("formats weights without trailing zeros", () => {
    expect(formatWeight(82.5)).toBe("82.5");
    expect(formatWeight(80)).toBe("80");
    expect(formatWeight(null)).toBe("");
  });
  it("formats durations and clocks", () => {
    expect(formatDuration(51)).toBe("51 min");
    expect(formatDuration(75)).toBe("1 h 15 min");
    expect(formatDuration(null)).toBe("In progress");
    expect(formatClock(90)).toBe("1:30");
    expect(formatClock(-3)).toBe("0:00");
  });
  it("names a workout by time of day", () => {
    expect(defaultWorkoutName(new Date(2026, 11, 15, 15, 36))).toBe("Afternoon Workout");
    expect(defaultWorkoutName(new Date(2026, 11, 15, 7))).toBe("Morning Workout");
  });
  it("summarises a workout as '3× Exercise' lines and groups by month", () => {
    const ex = new Map(demoExercises.map((e) => [e.id, e]));
    const w: Workout = {
      id: "w", name: "A", startedAt: "2026-12-14T19:15:00Z", endedAt: null, bodyweightKg: null, updatedAt: "",
      blocks: [
        { id: "1", exerciseId: "front-squat", sets: [1, 2, 3].map((i) => ({ id: String(i), type: "normal" as const, weightKg: 80, reps: 4 })) },
        { id: "2", exerciseId: "bench-press", sets: [] },
      ],
    };
    expect(workoutSummary(w, ex)).toEqual([{ count: 3, name: "Front Squat" }]);
    const nov = { ...w, id: "n", startedAt: "2026-11-30T10:00:00Z" };
    expect(groupByMonth([w, nov]).map((g) => [g.label, g.workouts.length])).toEqual([["December 2026", 1], ["November 2026", 1]]);
  });
});
