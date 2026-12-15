import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useMemo, useState } from "react";
import { db } from "../data/db";
import type { Exercise, Workout } from "../data/types";

export function useExercises(): Map<string, Exercise> {
  const list = useLiveQuery(() => db.exercises.toArray(), [], []);
  return useMemo(() => new Map(list.map((e) => [e.id, e])), [list]);
}

/** All workouts, newest first. `undefined` while loading. */
export function useWorkouts(): Workout[] | undefined {
  return useLiveQuery(() => db.workouts.orderBy("startedAt").reverse().toArray(), []);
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
