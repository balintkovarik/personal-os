// CSV export in the RepCount column layout (semicolon-separated, one row per set, newest workout first),
// so the file opens in a spreadsheet and `pos import repcount` can read it back.
// Weights are always kg here, whatever the display unit. Extra columns go at the end.
import type { Exercise, WeightUnit, Workout } from "../data/types";

const HEADER = ["Workout Start", "Workout End", "Exercise", "Weight", "Reps", "Notes", "Kcal", "Distance", "Duration", "Category", "Name", "Bodyweight", "Set Type", "RPE"];

const pad = (n: number) => String(n).padStart(2, "0");
export function localStamp(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;
const num = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));

export function workoutsToCsv(workouts: Workout[], exercises: Map<string, Exercise>, categoryNames: Map<string, string>): string {
  const rows = [HEADER.join(";")];
  const sorted = [...workouts].filter((w) => w.endedAt).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  for (const w of sorted) {
    for (const b of w.blocks) {
      const ex = exercises.get(b.exerciseId);
      for (const s of b.sets) {
        rows.push([
          localStamp(w.startedAt), localStamp(w.endedAt), quote(ex?.name ?? "Unknown"), num(s.weightKg), num(s.reps),
          quote(s.notes ?? ""), "", num(s.distanceM), num(s.durationS), quote(categoryNames.get(ex?.category ?? "") ?? ""),
          quote(w.name), num(w.bodyweightKg), s.type, num(s.rpe),
        ].join(";"));
      }
    }
  }
  return rows.join("\n") + "\n";
}

export function downloadCsv(workouts: Workout[], exercises: Map<string, Exercise>, categoryNames: Map<string, string>, _unit: WeightUnit) {
  const blob = new Blob(["﻿" + workoutsToCsv(workouts, exercises, categoryNames)], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `training-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}
