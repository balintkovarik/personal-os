// Pure operations on a workout document. Each returns a new object; nothing is mutated.
import { newId, nowIso } from "../data/ids";
import type { ExerciseBlock, Routine, RoutineExercise, SetType, TargetMode, Workout, WorkoutSet } from "../data/types";
import { defaultWorkoutName } from "./format";

export function createWorkout(now = new Date()): Workout {
  const iso = now.toISOString();
  return { id: newId(), name: defaultWorkoutName(now), startedAt: iso, endedAt: null, bodyweightKg: null, blocks: [], updatedAt: iso };
}

const touch = (w: Workout): Workout => ({ ...w, updatedAt: nowIso() });

function mapBlock(w: Workout, blockId: string, fn: (b: ExerciseBlock) => ExerciseBlock): Workout {
  return touch({ ...w, blocks: w.blocks.map((b) => (b.id === blockId ? fn(b) : b)) });
}

export function addBlock(w: Workout, exerciseId: string, supersetId?: string): Workout {
  return touch({ ...w, blocks: [...w.blocks, { id: newId(), exerciseId, sets: [], ...(supersetId ? { supersetId } : {}) }] });
}

export function removeBlock(w: Workout, blockId: string): Workout {
  const unlinked = unlinkSuperset(w, blockId);
  return touch({ ...unlinked, blocks: unlinked.blocks.filter((b) => b.id !== blockId) });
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

export type SetValues = Pick<WorkoutSet, "weightKg" | "reps" | "durationS" | "distanceM">;

export function addSet(w: Workout, blockId: string, values: SetValues, type: SetType = "normal", prefilled = false): Workout {
  return mapBlock(w, blockId, (b) => ({ ...b, sets: [...b.sets, { id: newId(), type, ...cleanValues(values), ...flag(values, prefilled) }] }));
}

/** Marks a set whose values were copied from earlier, so the UI can show them as not yet entered. */
function flag(v: SetValues, prefilled: boolean): { prefilled?: true } {
  const has = v.weightKg != null || v.reps != null || v.durationS != null || v.distanceM != null;
  return prefilled && has ? { prefilled: true } : {};
}

function cleanValues(v: SetValues): SetValues {
  const out: SetValues = { weightKg: v.weightKg ?? null, reps: v.reps ?? null };
  if (v.durationS !== undefined && v.durationS !== null) out.durationS = v.durationS;
  if (v.distanceM !== undefined && v.distanceM !== null) out.distanceM = v.distanceM;
  return out;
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

/** Ends the workout. Sets whose values were only copied from last time and never confirmed are dropped, and so are exercises left without sets. */
export function finishWorkout(w: Workout, now = new Date()): Workout {
  const blocks = w.blocks
    .map((b) => (b.sets.some((s) => s.prefilled) ? { ...b, sets: b.sets.filter((s) => !s.prefilled) } : b))
    .filter((b, i) => b.sets.length > 0 || w.blocks[i].sets.length === 0);
  return touch({ ...w, blocks, endedAt: w.endedAt ?? now.toISOString() });
}

/**
 * Start a new workout with the same exercises and sets as an earlier one.
 * "exact" copies its weights and reps; "latest" takes them from each exercise's most recent performance.
 */
export function repeatWorkout(source: Workout, now = new Date(), mode: "exact" | "latest" = "exact", history: Workout[] = []): Workout {
  const fresh = createWorkout(now);
  const supersets = new Map<string, string>();
  return {
    ...fresh,
    name: source.name,
    ...(source.routineId ? { routineId: source.routineId } : {}),
    blocks: source.blocks.map((b) => {
      const prev = mode === "latest" ? previousPerformance(history, b.exerciseId, fresh.startedAt)?.sets : undefined;
      return {
        id: newId(),
        exerciseId: b.exerciseId,
        ...(b.note ? { note: b.note } : {}),
        ...(b.supersetId ? { supersetId: mapId(supersets, b.supersetId) } : {}),
        sets: b.sets.map((s, i) => {
          const v = prev ? valuesAt(prev, s.type, indexOfType(b.sets, i)) ?? s : s;
          return { id: newId(), type: s.type, ...cleanValues(v), ...flag(v, true) };
        }),
      };
    }),
  };
}

const mapId = (m: Map<string, string>, id: string) => {
  if (!m.has(id)) m.set(id, newId());
  return m.get(id)!;
};

/** Position of set i among the sets of its own type (warm-ups and working sets are counted separately). */
const indexOfType = (sets: WorkoutSet[], i: number) => sets.slice(0, i).filter((s) => (s.type === "warmup") === (sets[i].type === "warmup")).length;

/** The n-th warm-up or n-th working set of an earlier performance, or its last one of that kind. */
function valuesAt(sets: WorkoutSet[], type: SetType, n: number): SetValues | null {
  const same = sets.filter((s) => (s.type === "warmup") === (type === "warmup"));
  const s = same[n] ?? same.at(-1);
  return s ? { weightKg: s.weightKg, reps: s.reps, durationS: s.durationS, distanceM: s.distanceM } : null;
}

// --- Supersets -------------------------------------------------------------------

/** Join a block with the one after it into a superset (or extend that block's superset). */
export function linkSuperset(w: Workout, blockId: string): Workout {
  const i = w.blocks.findIndex((b) => b.id === blockId);
  if (i < 0 || i >= w.blocks.length - 1) return w;
  const id = w.blocks[i].supersetId ?? w.blocks[i + 1].supersetId ?? newId();
  const old = w.blocks[i + 1].supersetId;
  return touch({
    ...w,
    blocks: w.blocks.map((b, j) => (j === i || j === i + 1 || (old && b.supersetId === old) ? { ...b, supersetId: id } : b)),
  });
}

/** Take a block out of its superset; a superset left with one block is dissolved. */
export function unlinkSuperset(w: Workout, blockId: string): Workout {
  const block = w.blocks.find((b) => b.id === blockId);
  if (!block?.supersetId) return w;
  const sid = block.supersetId;
  let blocks = w.blocks.map((b) => (b.id === blockId ? { ...b, supersetId: undefined } : b));
  if (blocks.filter((b) => b.supersetId === sid).length < 2) blocks = blocks.map((b) => (b.supersetId === sid ? { ...b, supersetId: undefined } : b));
  return touch({ ...w, blocks });
}

/** Runs of neighbouring blocks: a superset is one group, every other block its own group. */
export function groupBlocks<T extends { supersetId?: string }>(blocks: T[]): T[][] {
  const groups: T[][] = [];
  for (const b of blocks) {
    const last = groups.at(-1);
    if (last && b.supersetId && last[0].supersetId === b.supersetId) last.push(b);
    else groups.push([b]);
  }
  return groups;
}

// --- Routines --------------------------------------------------------------------

export function createRoutine(name: string, position: number): Routine {
  return { id: newId(), name: name.trim() || "New Routine", targetMode: "latest", position, exercises: [], updatedAt: nowIso() };
}

export function routineExercise(exerciseId: string, sets = 3, supersetId?: string): RoutineExercise {
  return { id: newId(), exerciseId, warmupSets: 0, sets, ...(supersetId ? { supersetId } : {}) };
}

/** A routine with the exercises and set counts of a workout ("Save as Routine"). */
export function routineFromWorkout(w: Workout, position: number): Routine {
  const supersets = new Map<string, string>();
  return {
    ...createRoutine(w.name, position),
    exercises: w.blocks.map((b) => ({
      id: newId(),
      exerciseId: b.exerciseId,
      warmupSets: b.sets.filter((s) => s.type === "warmup").length,
      sets: Math.max(1, b.sets.filter((s) => s.type !== "warmup").length),
      ...(b.note ? { note: b.note } : {}),
      ...(b.supersetId ? { supersetId: mapId(supersets, b.supersetId) } : {}),
    })),
  };
}

export function duplicateRoutine(r: Routine, position: number): Routine {
  const supersets = new Map<string, string>();
  return {
    ...r,
    id: newId(),
    name: `${r.name} (copy)`,
    position,
    updatedAt: nowIso(),
    exercises: r.exercises.map((x) => ({ ...x, id: newId(), ...(x.supersetId ? { supersetId: mapId(supersets, x.supersetId) } : {}) })),
  };
}

/**
 * Where the prefilled values come from:
 * "latest": the exercise's most recent performance in any workout;
 * "routine": its most recent performance in a workout started from the same routine.
 */
export function targetSets(history: Workout[], exerciseId: string, beforeIso: string, mode: TargetMode, routineId?: string): WorkoutSet[] | undefined {
  const pool = mode === "routine" && routineId ? history.filter((w) => w.routineId === routineId) : history;
  return previousPerformance(pool, exerciseId, beforeIso)?.sets ?? (mode === "routine" ? previousPerformance(history, exerciseId, beforeIso)?.sets : undefined);
}

/** A new workout with the routine's exercises, warm-ups and sets, prefilled from targets. */
export function startRoutine(r: Routine, history: Workout[], now = new Date(), mode: TargetMode = r.targetMode): Workout {
  const fresh = createWorkout(now);
  const supersets = new Map<string, string>();
  return {
    ...fresh,
    name: r.name,
    routineId: r.id,
    blocks: r.exercises.map((x) => {
      const prev = targetSets(history, x.exerciseId, fresh.startedAt, mode, r.id) ?? [];
      const sets: WorkoutSet[] = [
        ...Array.from({ length: x.warmupSets }, (_, i) => ({ id: newId(), type: "warmup" as const, ...cleanValues(valuesAt(prev, "warmup", i) ?? EMPTY), ...flag(valuesAt(prev, "warmup", i) ?? EMPTY, true) })),
        ...Array.from({ length: x.sets }, (_, i) => ({ id: newId(), type: "normal" as const, ...cleanValues(valuesAt(prev, "normal", i) ?? EMPTY), ...flag(valuesAt(prev, "normal", i) ?? EMPTY, true) })),
      ];
      return {
        id: newId(),
        exerciseId: x.exerciseId,
        ...(x.note ? { note: x.note } : {}),
        ...(x.supersetId ? { supersetId: mapId(supersets, x.supersetId) } : {}),
        sets,
      };
    }),
  };
}

const EMPTY: SetValues = { weightKg: null, reps: null };

/** Refill the values of a workout's sets from targets, e.g. after switching "Weight and Reps" from Latest to By Routine. */
export function applyTargets(w: Workout, history: Workout[], mode: TargetMode): Workout {
  return touch({
    ...w,
    blocks: w.blocks.map((b) => {
      const prev = targetSets(history, b.exerciseId, w.startedAt, mode, w.routineId);
      if (!prev) return b;
      return { ...b, sets: b.sets.map((s, i) => {
        const v = valuesAt(prev, s.type, indexOfType(b.sets, i));
        return { ...s, ...cleanValues(v ?? s), ...(v ? flag(v, true) : {}) };
      }) };
    }),
  });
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
export function nextSetValues(block: ExerciseBlock, previous: WorkoutSet[] | undefined): SetValues {
  const last = block.sets.at(-1);
  const src = last ?? previous?.find((s) => s.type === "normal") ?? previous?.[0];
  return { weightKg: src?.weightKg ?? null, reps: src?.reps ?? null, durationS: src?.durationS ?? null, distanceM: src?.distanceM ?? null };
}

/** Plain-text summary for sharing. */
export function workoutText(w: Workout, names: Map<string, string>, fmt: (s: WorkoutSet) => string): string {
  const d = new Date(w.startedAt).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const lines = [`${w.name} – ${d}`];
  for (const b of w.blocks) {
    lines.push("", `${names.get(b.exerciseId) ?? "Exercise"}${b.supersetId ? " (superset)" : ""}`);
    b.sets.forEach((s, i) => lines.push(`${s.type === "warmup" ? "W" : i + 1}. ${fmt(s)}${s.notes ? `  ${s.notes}` : ""}`));
  }
  if (w.notes) lines.push("", w.notes);
  return lines.join("\n");
}
