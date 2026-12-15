import type { Exercise, Workout } from "../data/types";

const locale = "en-GB";

export function formatWeight(kg: number | null | undefined): string {
  if (kg === null || kg === undefined) return "";
  return Number.isInteger(kg) ? String(kg) : String(Math.round(kg * 100) / 100);
}

export function monthKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function formatMonth(iso: string): string {
  return new Date(iso).toLocaleDateString(locale, { month: "long", year: "numeric" });
}

export function weekdayShort(iso: string): string {
  return new Date(iso).toLocaleDateString(locale, { weekday: "short" });
}

export function dayOfMonth(iso: string): string {
  return String(new Date(iso).getDate());
}

export function formatShortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(locale, { day: "numeric", month: "short" });
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return "–";
  const d = new Date(iso);
  const date = d.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short" });
  const time = d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  return `${date} at ${time}`;
}

export function durationMinutes(w: Pick<Workout, "startedAt" | "endedAt">): number | null {
  if (!w.endedAt) return null;
  return Math.max(0, Math.round((Date.parse(w.endedAt) - Date.parse(w.startedAt)) / 60000));
}

export function formatDuration(minutes: number | null): string {
  if (minutes === null) return "In progress";
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "3× Front Squat" lines for a workout card, in workout order. */
export function workoutSummary(w: Workout, exercises: Map<string, Exercise>): { count: number; name: string }[] {
  return w.blocks
    .filter((b) => b.sets.length > 0)
    .map((b) => ({ count: b.sets.length, name: exercises.get(b.exerciseId)?.name ?? "Unknown exercise" }));
}

export function defaultWorkoutName(date = new Date()): string {
  const h = date.getHours();
  if (h < 5) return "Night Workout";
  if (h < 12) return "Morning Workout";
  if (h < 17) return "Afternoon Workout";
  if (h < 22) return "Evening Workout";
  return "Night Workout";
}

export function groupByMonth(workouts: Workout[]): { key: string; label: string; workouts: Workout[] }[] {
  const groups = new Map<string, Workout[]>();
  for (const w of workouts) {
    const k = monthKey(w.startedAt);
    groups.set(k, [...(groups.get(k) ?? []), w]);
  }
  return [...groups.entries()].map(([key, list]) => ({ key, label: formatMonth(list[0].startedAt), workouts: list }));
}
