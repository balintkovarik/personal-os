import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useMemo, useState } from "react";
import { db } from "../data/db";
import type { Category, Exercise, Routine, Run, RunPlan, Workout } from "../data/types";

export function useExercises(): Map<string, Exercise> {
  const list = useLiveQuery(() => db.exercises.toArray(), [], []);
  return useMemo(() => new Map(list.map((e) => [e.id, e])), [list]);
}

/** All workouts, newest first. `undefined` while loading. */
export function useWorkouts(): Workout[] | undefined {
  return useLiveQuery(() => db.workouts.orderBy("startedAt").reverse().toArray(), []);
}

/** Categories in their saved order. */
export function useCategories(): Category[] {
  return useLiveQuery(() => db.categories.orderBy("position").toArray(), [], []);
}

export function useCategoryNames(): Map<string, string> {
  const list = useCategories();
  return useMemo(() => new Map(list.map((c) => [c.id, c.name])), [list]);
}

/** Routines in their saved order. `undefined` while loading. */
export function useRoutines(): Routine[] | undefined {
  return useLiveQuery(() => db.routines.orderBy("position").toArray(), []);
}

export function useNow(intervalMs: number, enabled = true): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!enabled) return;
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs, enabled]);
  return now;
}

/** Run plans by date (undated templates last). `undefined` while loading. */
export function useRunPlans(): RunPlan[] | undefined {
  return useLiveQuery(async () => {
    const all = await db.runPlans.toArray();
    return all.sort((a, b) => (a.date && b.date ? a.date.localeCompare(b.date) : a.date ? -1 : b.date ? 1 : a.name.localeCompare(b.name)));
  }, []);
}

/** Runs, newest first. `undefined` while loading. */
export function useRuns(): Run[] | undefined {
  return useLiveQuery(() => db.runs.orderBy("startedAt").reverse().toArray(), []);
}
