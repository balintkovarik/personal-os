// Numbers derived from logged workouts: volume, estimated 1RM, records, history and chart series.
// Warm-up sets and sets flagged for review never count towards records.
import type { Exercise, ExerciseType, Workout, WorkoutSet } from "../data/types";

/** Sets copied from an earlier workout and not confirmed yet do not count for anything. */
export const isConfirmed = (s: WorkoutSet) => !s.prefilled;
export const isWorkingSet = (s: WorkoutSet) => s.type !== "warmup" && !s.needsReview && isConfirmed(s);

/** Most recent bodyweight logged on or before a date, if any. */
export function bodyweightAt(workouts: Workout[], iso: string): number | null {
  let best: Workout | null = null;
  for (const w of workouts) {
    if (w.bodyweightKg && w.startedAt <= iso && (!best || w.startedAt > best.startedAt)) best = w;
  }
  return best?.bodyweightKg ?? null;
}

/** Load lifted in one rep, in kg: the bar for weight exercises, bodyweight ± load for bodyweight types. */
export function effectiveLoad(set: WorkoutSet, ex: Pick<Exercise, "type" | "bodyweightFactor">, bodyweight: number | null): number | null {
  const w = set.weightKg ?? 0;
  const bw = (bodyweight ?? 0) * (ex.bodyweightFactor ?? 1);
  switch (ex.type) {
    case "weight_reps": return set.weightKg;
    case "bodyweight_reps": return bw + w;
    case "assisted_bodyweight": return Math.max(0, bw - w);
    case "reps_only": return bw;
    default: return null;
  }
}

/** Weight × reps of one set, counting single-arm / single-leg work twice. */
export function setVolume(set: WorkoutSet, ex: Exercise, bodyweight: number | null): number {
  const load = effectiveLoad(set, ex, bodyweight);
  if (load === null || !set.reps) return 0;
  return load * set.reps * (ex.unilateral ? 2 : 1);
}

/** Epley estimate; a single is its own 1RM. Sets above 15 reps give no estimate. */
export function estimate1RM(weight: number | null, reps: number | null): number | null {
  if (!weight || !reps || reps < 1 || reps > 15) return null;
  if (reps === 1) return weight;
  return Math.round(weight * (1 + reps / 30) * 10) / 10;
}

export function workoutVolume(w: Workout, exercises: Map<string, Exercise>, bodyweight: number | null = w.bodyweightKg): number {
  let v = 0;
  for (const b of w.blocks) {
    const ex = exercises.get(b.exerciseId);
    if (!ex) continue;
    for (const s of b.sets) if (s.type !== "warmup" && isConfirmed(s)) v += setVolume(s, ex, bodyweight);
  }
  return v;
}

export function workoutSetCount(w: Workout): number {
  return w.blocks.reduce((n, b) => n + b.sets.filter((s) => s.type !== "warmup" && isConfirmed(s)).length, 0);
}

// --- Per-exercise history -------------------------------------------------------

export interface ExerciseSession {
  workout: Workout;
  sets: WorkoutSet[];
}

/** Every workout that includes the exercise, newest first. */
export function exerciseHistory(workouts: Workout[], exerciseId: string): ExerciseSession[] {
  const out: ExerciseSession[] = [];
  for (const w of workouts) {
    const sets = w.blocks.filter((b) => b.exerciseId === exerciseId).flatMap((b) => b.sets);
    if (sets.length) out.push({ workout: w, sets });
  }
  return out.sort((a, b) => b.workout.startedAt.localeCompare(a.workout.startedAt));
}

// --- Records ----------------------------------------------------------------------

export interface RecordEntry {
  value: number;
  set: WorkoutSet;
  workout: Workout;
}

export interface ExerciseRecords {
  /** Heaviest weight per exact rep count, for weight-based types. */
  byReps: { reps: number; entry: RecordEntry }[];
  heaviest?: RecordEntry;
  best1RM?: RecordEntry;
  mostReps?: RecordEntry;
  bestSetVolume?: RecordEntry;
  bestSessionVolume?: { value: number; workout: Workout };
  longest?: RecordEntry;
  farthest?: RecordEntry;
}

const better = (cur: RecordEntry | undefined, value: number, set: WorkoutSet, workout: Workout): RecordEntry | undefined =>
  // Ties keep the earlier record: a record is the first time a value was reached.
  !cur || value > cur.value || (value === cur.value && workout.startedAt < cur.workout.startedAt) ? { value, set, workout } : cur;

export const usesWeight = (t: ExerciseType) => t === "weight_reps" || t === "bodyweight_reps" || t === "assisted_bodyweight";

export function exerciseRecords(workouts: Workout[], ex: Exercise): ExerciseRecords {
  const r: ExerciseRecords = { byReps: [] };
  const byReps = new Map<number, RecordEntry>();
  for (const { workout, sets } of exerciseHistory(workouts, ex.id)) {
    const bw = workout.bodyweightKg ?? bodyweightAt(workouts, workout.startedAt);
    let session = 0;
    for (const s of sets) {
      if (!isWorkingSet(s)) continue;
      const vol = setVolume(s, ex, bw);
      session += vol;
      if (vol > 0) r.bestSetVolume = better(r.bestSetVolume, vol, s, workout);
      if (s.reps) r.mostReps = better(r.mostReps, s.reps, s, workout);
      if (s.durationS) r.longest = better(r.longest, s.durationS, s, workout);
      if (s.distanceM) r.farthest = better(r.farthest, s.distanceM, s, workout);
      if (usesWeight(ex.type) && s.weightKg !== null && s.reps) {
        // Assisted: less assistance is better, so the record is the lowest weight.
        const value = ex.type === "assisted_bodyweight" ? -s.weightKg : s.weightKg;
        r.heaviest = better(r.heaviest, value, s, workout);
        byReps.set(s.reps, better(byReps.get(s.reps), value, s, workout)!);
        const e = estimate1RM(effectiveLoad(s, ex, bw), s.reps);
        if (e && ex.type !== "assisted_bodyweight") r.best1RM = better(r.best1RM, e, s, workout);
      }
    }
    if (session > 0 && (!r.bestSessionVolume || session > r.bestSessionVolume.value)) r.bestSessionVolume = { value: session, workout };
  }
  r.byReps = [...byReps.entries()].sort((a, b) => a[0] - b[0]).map(([reps, entry]) => ({ reps, entry }));
  return r;
}

/**
 * Sets in `workout` that beat everything before them: no earlier working set (in earlier
 * workouts or earlier in this one) had at least this weight and at least these reps.
 * A heavier triple counts, and so does an extra rep at the same weight.
 */
export function prSetIds(workouts: Workout[], workout: Workout, ex: Exercise): Set<string> {
  const ids = new Set<string>();
  if (!usesWeight(ex.type) && ex.type !== "reps_only") return ids;
  const sign = ex.type === "assisted_bodyweight" ? -1 : 1;
  const seen: [number, number][] = [];
  for (const w of workouts) {
    if (w.id === workout.id || w.startedAt >= workout.startedAt) continue;
    for (const b of w.blocks) if (b.exerciseId === ex.id) for (const s of b.sets) {
      if (isWorkingSet(s) && s.reps) seen.push([sign * (s.weightKg ?? 0), s.reps]);
    }
  }
  if (seen.length === 0) return ids; // the first time is not a record
  for (const b of workout.blocks) if (b.exerciseId === ex.id) for (const s of b.sets) {
    if (!isWorkingSet(s) || !s.reps) continue;
    const w = sign * (s.weightKg ?? 0);
    if (!seen.some(([pw, pr]) => pw >= w && pr >= s.reps!)) ids.add(s.id);
    seen.push([w, s.reps]);
  }
  return ids;
}

// --- Chart series -------------------------------------------------------------

export type Metric = "e1rm" | "maxWeight" | "volume" | "sets" | "reps" | "maxReps" | "duration" | "distance";
export type Grouping = "workout" | "week" | "month" | "year";

export const METRICS: { id: Metric; label: string; types: ExerciseType[] }[] = [
  { id: "e1rm", label: "Estimated 1RM", types: ["weight_reps", "bodyweight_reps"] },
  { id: "maxWeight", label: "Max weight", types: ["weight_reps", "bodyweight_reps", "assisted_bodyweight"] },
  { id: "volume", label: "Volume", types: ["weight_reps", "bodyweight_reps", "assisted_bodyweight", "reps_only"] },
  { id: "maxReps", label: "Max reps", types: ["bodyweight_reps", "assisted_bodyweight", "reps_only"] },
  { id: "sets", label: "Sets", types: ["weight_reps", "bodyweight_reps", "assisted_bodyweight", "reps_only", "duration", "distance_duration"] },
  { id: "reps", label: "Reps", types: ["weight_reps", "bodyweight_reps", "assisted_bodyweight", "reps_only"] },
  { id: "duration", label: "Time", types: ["duration", "distance_duration"] },
  { id: "distance", label: "Distance", types: ["distance_duration"] },
];

/** Aggregation per metric when several workouts fall into one group. */
const SUMMED: Metric[] = ["volume", "sets", "reps", "duration", "distance"];

export interface Point {
  t: number; // ms, start of the group (or of the workout)
  v: number;
}

function sessionValue(metric: Metric, sets: WorkoutSet[], ex: Exercise, bw: number | null): number | null {
  const work = sets.filter(isWorkingSet);
  if (!work.length) return null;
  const max = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x !== null && x !== undefined);
    return v.length ? Math.max(...v) : null;
  };
  switch (metric) {
    case "e1rm": return max(work.map((s) => estimate1RM(effectiveLoad(s, ex, bw), s.reps)));
    case "maxWeight": return max(work.map((s) => (s.reps ? s.weightKg : null)));
    case "volume": return work.reduce((a, s) => a + setVolume(s, ex, bw), 0);
    case "sets": return work.length;
    case "reps": return work.reduce((a, s) => a + (s.reps ?? 0), 0);
    case "maxReps": return max(work.map((s) => s.reps));
    case "duration": return work.reduce((a, s) => a + (s.durationS ?? 0), 0);
    case "distance": return work.reduce((a, s) => a + (s.distanceM ?? 0), 0);
  }
}

/** Monday 00:00 local time of the week containing `t`. */
export function startOfWeek(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

export function groupStart(t: number, g: Grouping): number {
  const d = new Date(t);
  if (g === "week") return startOfWeek(t);
  if (g === "month") return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  if (g === "year") return new Date(d.getFullYear(), 0, 1).getTime();
  return t;
}

export function exerciseSeries(workouts: Workout[], ex: Exercise, metric: Metric, grouping: Grouping, fromMs = -Infinity): Point[] {
  const groups = new Map<number, number[]>();
  for (const { workout, sets } of exerciseHistory(workouts, ex.id)) {
    const t = Date.parse(workout.startedAt);
    if (t < fromMs) continue;
    const bw = workout.bodyweightKg ?? bodyweightAt(workouts, workout.startedAt);
    const v = sessionValue(metric, sets, ex, bw);
    if (v === null || (v === 0 && !SUMMED.includes(metric))) continue;
    const k = groupStart(t, grouping);
    groups.set(k, [...(groups.get(k) ?? []), v]);
  }
  return [...groups.entries()]
    .map(([t, vs]) => ({ t, v: SUMMED.includes(metric) ? vs.reduce((a, b) => a + b, 0) : Math.max(...vs) }))
    .sort((a, b) => a.t - b.t);
}

/** Trailing moving average over `window` points: the thick trend line. */
export function movingAverage(points: Point[], window = 5): Point[] {
  return points.map((p, i) => {
    const slice = points.slice(Math.max(0, i - window + 1), i + 1);
    return { t: p.t, v: slice.reduce((a, x) => a + x.v, 0) / slice.length };
  });
}

// --- Overview -------------------------------------------------------------------

/** Volume per group and category, for the stacked overview chart. */
export function volumeByCategory(workouts: Workout[], exercises: Map<string, Exercise>, grouping: Grouping, fromMs: number) {
  const out = new Map<number, Map<string, number>>();
  for (const w of workouts) {
    const t = Date.parse(w.startedAt);
    if (t < fromMs || !w.endedAt) continue;
    const bw = w.bodyweightKg ?? bodyweightAt(workouts, w.startedAt);
    const k = groupStart(t, grouping);
    const row = out.get(k) ?? new Map<string, number>();
    for (const b of w.blocks) {
      const ex = exercises.get(b.exerciseId);
      if (!ex) continue;
      const v = b.sets.filter(isWorkingSet).reduce((a, s) => a + setVolume(s, ex, bw), 0);
      if (v) row.set(ex.category, (row.get(ex.category) ?? 0) + v);
    }
    out.set(k, row);
  }
  return out;
}

export function workoutsPerGroup(workouts: Workout[], grouping: Grouping, fromMs: number): Point[] {
  const m = new Map<number, number>();
  for (const w of workouts) {
    const t = Date.parse(w.startedAt);
    if (t < fromMs) continue;
    const k = groupStart(t, grouping);
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].map(([t, v]) => ({ t, v })).sort((a, b) => a.t - b.t);
}

/** Weeks in a row, up to this week or last week, with at least one workout. */
export function weekStreak(workouts: Workout[], now = Date.now()): number {
  const weeks = new Set(workouts.map((w) => startOfWeek(Date.parse(w.startedAt))));
  let wk = startOfWeek(now);
  if (!weeks.has(wk)) wk = startOfWeek(wk - 86400000);
  let n = 0;
  while (weeks.has(wk)) {
    n++;
    wk = startOfWeek(wk - 86400000);
  }
  return n;
}

export function bodyweightSeries(workouts: Workout[], fromMs = -Infinity): Point[] {
  return workouts
    .filter((w) => w.bodyweightKg && Date.parse(w.startedAt) >= fromMs)
    .map((w) => ({ t: Date.parse(w.startedAt), v: w.bodyweightKg! }))
    .sort((a, b) => a.t - b.t);
}
