// Pure operations on a workout document. Each returns a new object; nothing is mutated.
import { newId, nowIso } from "../data/ids";
import type { ExerciseBlock, SetType, Workout, WorkoutSet } from "../data/types";
import { defaultWorkoutName } from "./format";

export function createWorkout(now = new Date()): Workout {
  const iso = now.toISOString();
  return { id: newId(), name: defaultWorkoutName(now), startedAt: iso, endedAt: null, bodyweightKg: null, blocks: [], updatedAt: iso };
}

const touch = (w: Workout): Workout => ({ ...w, updatedAt: nowIso() });

function mapBlock(w: Workout, blockId: string, fn: (b: ExerciseBlock) => ExerciseBlock): Workout {
  return touch({ ...w, blocks: w.blocks.map((b) => (b.id === blockId ? fn(b) : b)) });
}

export function addBlock(w: Workout, exerciseId: string): Workout {
  return touch({ ...w, blocks: [...w.blocks, { id: newId(), exerciseId, sets: [] }] });
}

export function removeBlock(w: Workout, blockId: string): Workout {
  return touch({ ...w, blocks: w.blocks.filter((b) => b.id !== blockId) });
}

export function moveBlock(w: Workout, blockId: string, delta: -1 | 1): Workout {
  const i = w.blocks.findIndex((b) => b.id === blockId);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= w.blocks.length) return w;
  const blocks = [...w.blocks];
  [blocks[i], blocks[j]] = [blocks[j], blocks[i]];
  return touch({ ...w, blocks });
}

export function replaceExercise(w: Workout, blockId: string, exerciseId: string): Workout {
  return mapBlock(w, blockId, (b) => ({ ...b, exerciseId }));
}

export function setBlockNote(w: Workout, blockId: string, note: string): Workout {
  return mapBlock(w, blockId, (b) => ({ ...b, note: note.trim() || undefined }));
}

export function addSet(w: Workout, blockId: string, values: Pick<WorkoutSet, "weightKg" | "reps">): Workout {
  return mapBlock(w, blockId, (b) => ({
    ...b,
    sets: [...b.sets, { id: newId(), type: "normal", weightKg: values.weightKg, reps: values.reps }],
  }));
}

export function updateSet(w: Workout, blockId: string, setId: string, patch: Partial<Omit<WorkoutSet, "id">>): Workout {
  return mapBlock(w, blockId, (b) => ({ ...b, sets: b.sets.map((s) => (s.id === setId ? { ...s, ...patch } : s)) }));
}

export function setSetType(w: Workout, blockId: string, setId: string, type: SetType): Workout {
  return updateSet(w, blockId, setId, { type });
}

export function removeSet(w: Workout, blockId: string, setId: string): Workout {
  return mapBlock(w, blockId, (b) => ({ ...b, sets: b.sets.filter((s) => s.id !== setId) }));
}

/** Insert `times` copies of a set right after it. */
export function copySet(w: Workout, blockId: string, setId: string, times = 1): Workout {
  return mapBlock(w, blockId, (b) => {
    const i = b.sets.findIndex((s) => s.id === setId);
    if (i < 0) return b;
    const { id: _id, needsReview: _r, ...rest } = b.sets[i];
    const copies = Array.from({ length: Math.max(1, times) }, () => ({ ...rest, id: newId() }));
    return { ...b, sets: [...b.sets.slice(0, i + 1), ...copies, ...b.sets.slice(i + 1)] };
  });
}

export function finishWorkout(w: Workout, now = new Date()): Workout {
  return touch({ ...w, endedAt: w.endedAt ?? now.toISOString() });
}

/** Start a new workout with the same exercises and sets as an earlier one. */
export function repeatWorkout(source: Workout, now = new Date()): Workout {
  return {
    ...createWorkout(now),
    name: source.name,
    blocks: source.blocks.map((b) => ({
      id: newId(),
      exerciseId: b.exerciseId,
      note: b.note,
      sets: b.sets.map((s) => ({ id: newId(), type: s.type, weightKg: s.weightKg, reps: s.reps })),
    })),
  };
}

/** The most recent earlier workout that includes the exercise, and that block's sets. */
export function previousPerformance(
  workouts: Workout[],
  exerciseId: string,
  beforeIso: string,
): { workout: Workout; sets: WorkoutSet[] } | null {
  let best: { workout: Workout; sets: WorkoutSet[] } | null = null;
  for (const w of workouts) {
    if (w.startedAt >= beforeIso) continue;
    if (best && w.startedAt <= best.workout.startedAt) continue;
    const sets = w.blocks.filter((b) => b.exerciseId === exerciseId).flatMap((b) => b.sets);
    if (sets.length) best = { workout: w, sets };
  }
  return best;
}

/** Values for a newly added set: repeat this block's last set, else last time's set at the same position. */
export function nextSetValues(block: ExerciseBlock, previous: WorkoutSet[] | undefined): Pick<WorkoutSet, "weightKg" | "reps"> {
  const last = block.sets.at(-1);
  if (last) return { weightKg: last.weightKg, reps: last.reps };
  const prev = previous?.find((s) => s.type === "normal") ?? previous?.[0];
  return { weightKg: prev?.weightKg ?? null, reps: prev?.reps ?? null };
}
