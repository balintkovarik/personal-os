// All reads and writes go through here. Every write also records the change in `pending`,
// which the sync module (sync.ts) sends to the server.
import { db, type TrainingDB } from "./db";
import { newId, nowIso } from "./ids";
import {
  DEFAULT_CATEGORIES,
  DEFAULT_SETTINGS,
  type Category,
  type Exercise,
  type ExerciseType,
  type ExportFile,
  type RecordKind,
  type Routine,
  type Run,
  type RunPlan,
  type Settings,
  type Workout,
} from "./types";

const BODYWEIGHT_TYPES: ExerciseType[] = ["bodyweight_reps", "assisted_bodyweight", "reps_only"];

/** Ids that never go to the server (made-up demo data). */
export const isLocalOnly = (id: string) => id.startsWith("demo-");

async function mark(database: TrainingDB, kind: RecordKind, id: string, deleted = false) {
  if (isLocalOnly(id)) return;
  await database.pending.put({ key: `${kind}:${id}`, kind, id, deleted, at: nowIso() });
}

const allTables = (d: TrainingDB) => [d.exercises, d.workouts, d.categories, d.routines, d.runPlans, d.runs, d.meta, d.pending];

// --- Workouts -----------------------------------------------------------------

export async function getWorkout(id: string, database: TrainingDB = db) {
  return database.workouts.get(id);
}

export async function putWorkout(w: Workout, database: TrainingDB = db) {
  await database.transaction("rw", database.workouts, database.pending, async () => {
    await database.workouts.put(w);
    await mark(database, "workout", w.id);
  });
}

/** Read-modify-write in one transaction. */
export async function updateWorkout(id: string, fn: (w: Workout) => Workout, database: TrainingDB = db) {
  await database.transaction("rw", database.workouts, database.pending, async () => {
    const w = await database.workouts.get(id);
    if (!w) return;
    await database.workouts.put(fn(w));
    await mark(database, "workout", id);
  });
}

export async function deleteWorkout(id: string, database: TrainingDB = db) {
  await deleteWorkouts([id], database);
}

export async function deleteWorkouts(ids: string[], database: TrainingDB = db) {
  await database.transaction("rw", database.workouts, database.pending, async () => {
    await database.workouts.bulkDelete(ids);
    for (const id of ids) await mark(database, "workout", id, true);
  });
}

export async function activeWorkout(database: TrainingDB = db) {
  const all = await database.workouts.toArray();
  return all.filter((w) => !w.endedAt).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
}

// --- Exercises ----------------------------------------------------------------

export function newExercise(name: string, category: string, type: ExerciseType = "weight_reps"): Exercise {
  return { id: newId(), name: name.trim(), category, type, isBodyweight: BODYWEIGHT_TYPES.includes(type), updatedAt: nowIso() };
}

export async function createExercise(name: string, category: string, type: ExerciseType = "weight_reps", database: TrainingDB = db): Promise<Exercise> {
  const ex = newExercise(name, category, type);
  await putExercise(ex, database);
  return ex;
}

export async function putExercise(e: Exercise, database: TrainingDB = db) {
  const ex = { ...e, isBodyweight: BODYWEIGHT_TYPES.includes(e.type), updatedAt: nowIso() };
  await database.transaction("rw", database.exercises, database.pending, async () => {
    await database.exercises.put(ex);
    await mark(database, "exercise", ex.id);
  });
}

/** Number of logged sets and routines that use an exercise. */
export async function exerciseUsage(id: string, database: TrainingDB = db) {
  let sets = 0;
  await database.workouts.each((w) => { for (const b of w.blocks) if (b.exerciseId === id) sets += b.sets.length; });
  const routines = (await database.routines.toArray()).filter((r) => r.exercises.some((x) => x.exerciseId === id)).length;
  return { sets, routines };
}

/** Delete an exercise together with its sets in every workout and routine. */
export async function deleteExercise(id: string, database: TrainingDB = db) {
  await database.transaction("rw", allTables(database), async () => {
    await rewriteReferences(database, id, null);
    await database.exercises.delete(id);
    await mark(database, "exercise", id, true);
  });
}

/** Move all history and routine entries of one exercise to another, then delete the first ("Transfer exercise data"). */
export async function transferExercise(fromId: string, toId: string, database: TrainingDB = db) {
  if (fromId === toId) return;
  await database.transaction("rw", allTables(database), async () => {
    await rewriteReferences(database, fromId, toId);
    await database.exercises.delete(fromId);
    await mark(database, "exercise", fromId, true);
  });
}

async function rewriteReferences(database: TrainingDB, fromId: string, toId: string | null) {
  const now = nowIso();
  const workouts = await database.workouts.filter((w) => w.blocks.some((b) => b.exerciseId === fromId)).toArray();
  for (const w of workouts) {
    const blocks = toId
      ? w.blocks.map((b) => (b.exerciseId === fromId ? { ...b, exerciseId: toId } : b))
      : w.blocks.filter((b) => b.exerciseId !== fromId);
    await database.workouts.put({ ...w, blocks, updatedAt: now });
    await mark(database, "workout", w.id);
  }
  const routines = await database.routines.filter((r) => r.exercises.some((x) => x.exerciseId === fromId)).toArray();
  for (const r of routines) {
    const exercises = toId
      ? r.exercises.map((x) => (x.exerciseId === fromId ? { ...x, exerciseId: toId } : x))
      : r.exercises.filter((x) => x.exerciseId !== fromId);
    await database.routines.put({ ...r, exercises, updatedAt: now });
    await mark(database, "routine", r.id);
  }
  const variants = await database.exercises.filter((e) => e.variantOf === fromId).toArray();
  for (const v of variants) {
    await database.exercises.put({ ...v, variantOf: toId ?? undefined, updatedAt: now });
    await mark(database, "exercise", v.id);
  }
}

// --- Categories ---------------------------------------------------------------

export async function putCategory(c: Category, database: TrainingDB = db) {
  await database.transaction("rw", database.categories, database.pending, async () => {
    await database.categories.put({ ...c, updatedAt: nowIso() });
    await mark(database, "category", c.id);
  });
}

export async function createCategory(name: string, database: TrainingDB = db): Promise<Category> {
  const position = ((await database.categories.orderBy("position").last())?.position ?? -1) + 1;
  const c: Category = { id: newId(), name: name.trim(), position, updatedAt: nowIso() };
  await putCategory(c, database);
  return c;
}

/** Save a new order: `ids` lists every category from first to last. */
export async function reorderCategories(ids: string[], database: TrainingDB = db) {
  await database.transaction("rw", database.categories, database.pending, async () => {
    for (const [position, id] of ids.entries()) {
      const c = await database.categories.get(id);
      if (c && c.position !== position) {
        await database.categories.put({ ...c, position, updatedAt: nowIso() });
        await mark(database, "category", id);
      }
    }
  });
}

/** Delete a category; its exercises move to `moveTo`. */
export async function deleteCategory(id: string, moveTo: string, database: TrainingDB = db) {
  await database.transaction("rw", database.categories, database.exercises, database.pending, async () => {
    const affected = await database.exercises.where("category").equals(id).toArray();
    for (const e of affected) {
      await database.exercises.put({ ...e, category: moveTo, updatedAt: nowIso() });
      await mark(database, "exercise", e.id);
    }
    await database.categories.delete(id);
    await mark(database, "category", id, true);
  });
}

// --- Routines -----------------------------------------------------------------

export async function putRoutine(r: Routine, database: TrainingDB = db) {
  await database.transaction("rw", database.routines, database.pending, async () => {
    await database.routines.put({ ...r, updatedAt: nowIso() });
    await mark(database, "routine", r.id);
  });
}

export async function updateRoutine(id: string, fn: (r: Routine) => Routine, database: TrainingDB = db) {
  await database.transaction("rw", database.routines, database.pending, async () => {
    const r = await database.routines.get(id);
    if (!r) return;
    await database.routines.put({ ...fn(r), updatedAt: nowIso() });
    await mark(database, "routine", id);
  });
}

export async function nextRoutinePosition(database: TrainingDB = db) {
  return ((await database.routines.orderBy("position").first())?.position ?? 1) - 1;
}

export async function deleteRoutine(id: string, database: TrainingDB = db) {
  await database.transaction("rw", database.routines, database.pending, async () => {
    await database.routines.delete(id);
    await mark(database, "routine", id, true);
  });
}

export async function reorderRoutines(ids: string[], database: TrainingDB = db) {
  await database.transaction("rw", database.routines, database.pending, async () => {
    for (const [position, id] of ids.entries()) {
      const r = await database.routines.get(id);
      if (r && r.position !== position) {
        await database.routines.put({ ...r, position, updatedAt: nowIso() });
        await mark(database, "routine", id);
      }
    }
  });
}

// --- Run plans and runs ---------------------------------------------------------

export async function putRunPlan(p: RunPlan, database: TrainingDB = db) {
  await database.transaction("rw", database.runPlans, database.pending, async () => {
    await database.runPlans.put({ ...p, updatedAt: nowIso() });
    await mark(database, "runPlan", p.id);
  });
}

export async function updateRunPlan(id: string, fn: (p: RunPlan) => RunPlan, database: TrainingDB = db) {
  await database.transaction("rw", database.runPlans, database.pending, async () => {
    const p = await database.runPlans.get(id);
    if (!p) return;
    await database.runPlans.put({ ...fn(p), updatedAt: nowIso() });
    await mark(database, "runPlan", id);
  });
}

/** Delete a plan. Runs linked to it keep their data and become unplanned runs. */
export async function deleteRunPlan(id: string, database: TrainingDB = db) {
  await database.transaction("rw", database.runPlans, database.runs, database.pending, async () => {
    for (const r of await database.runs.where("planId").equals(id).toArray()) {
      const { planId: _gone, ...rest } = r;
      await database.runs.put({ ...rest, updatedAt: nowIso() });
      await mark(database, "run", r.id);
    }
    await database.runPlans.delete(id);
    await mark(database, "runPlan", id, true);
  });
}

/** A run that came from this file, if one is already saved (importing a file twice must not make a second run). */
export async function runFromFile(externalId: string, database: TrainingDB = db) {
  return database.runs.where("externalId").equals(externalId).first();
}

export async function putRun(r: Run, database: TrainingDB = db): Promise<"saved" | "duplicate"> {
  return database.transaction("rw", database.runs, database.pending, async () => {
    if (r.externalId) {
      const same = await database.runs.where("externalId").equals(r.externalId).first();
      if (same && same.id !== r.id) return "duplicate" as const;
    }
    await database.runs.put({ ...r, updatedAt: nowIso() });
    await mark(database, "run", r.id);
    return "saved" as const;
  });
}

export async function deleteRun(id: string, database: TrainingDB = db) {
  await database.transaction("rw", database.runs, database.pending, async () => {
    await database.runs.delete(id);
    await mark(database, "run", id, true);
  });
}

/** Link a run to a plan, or detach it (planId null). An existing link is only replaced when `replace` is set. */
export async function linkRun(runId: string, planId: string | null, replace = false, database: TrainingDB = db): Promise<"linked" | "already-linked"> {
  return database.transaction("rw", database.runs, database.pending, async () => {
    const r = await database.runs.get(runId);
    if (!r) return "linked" as const;
    if (planId && r.planId && r.planId !== planId && !replace) return "already-linked" as const;
    const { planId: _old, ...rest } = r;
    await database.runs.put({ ...rest, ...(planId ? { planId } : {}), updatedAt: nowIso() });
    await mark(database, "run", runId);
    return "linked" as const;
  });
}

// --- Settings -----------------------------------------------------------------

export async function getSettings(database: TrainingDB = db): Promise<Settings> {
  const m = await database.meta.get("settings");
  return { ...DEFAULT_SETTINGS, ...(m?.value as Partial<Settings> | undefined) };
}

export async function saveSettings(patch: Partial<Settings>, database: TrainingDB = db) {
  await database.transaction("rw", database.meta, database.pending, async () => {
    const value = { ...(await getSettings(database)), ...patch, updatedAt: nowIso() };
    await database.meta.put({ key: "settings", value });
    await mark(database, "settings", "settings");
  });
}

// --- Files --------------------------------------------------------------------

export function isExportFile(x: unknown): x is ExportFile {
  const f = x as ExportFile;
  return !!f && f.format === "personal-os/training" && (f.version === 1 || f.version === 2) && Array.isArray(f.exercises) && Array.isArray(f.workouts);
}

/** Fill in fields that older files (version 1, `pos export`) leave out. */
export function normalizeExercise(e: Exercise): Exercise {
  const type = e.type ?? (e.isBodyweight ? "bodyweight_reps" : "weight_reps");
  return { ...e, type, isBodyweight: BODYWEIGHT_TYPES.includes(type) };
}

/**
 * Merge an export into the device: same ids are overwritten, nothing else is removed.
 * Imported records are queued for the server too, except made-up demo data.
 */
export async function importFile(file: ExportFile, database: TrainingDB = db, queue = true) {
  await database.transaction("rw", allTables(database), async () => {
    const exercises = file.exercises.map(normalizeExercise);
    await database.exercises.bulkPut(exercises);
    await database.workouts.bulkPut(file.workouts);
    // Categories named by exercises but missing on the device are created.
    const known = new Set((await database.categories.toArray()).map((c) => c.id));
    const cats = [...(file.categories ?? [])];
    for (const e of exercises) {
      if (!known.has(e.category) && !cats.some((c) => c.id === e.category)) {
        const def = DEFAULT_CATEGORIES.find((c) => c.id === e.category);
        cats.push({ id: e.category, name: def?.name ?? e.category, position: 100 + cats.length, updatedAt: nowIso() });
      }
    }
    await database.categories.bulkPut(cats);
    if (file.routines) await database.routines.bulkPut(file.routines);
    if (file.settings) await database.meta.put({ key: "settings", value: file.settings });
    if (file.runPlans) await database.runPlans.bulkPut(file.runPlans);
    if (file.runs) await database.runs.bulkPut(file.runs);
    if (!queue) return;
    for (const p of file.runPlans ?? []) await mark(database, "runPlan", p.id);
    for (const r of file.runs ?? []) await mark(database, "run", r.id);
    for (const e of exercises) await mark(database, "exercise", e.id);
    for (const w of file.workouts) await mark(database, "workout", w.id);
    for (const c of cats) await mark(database, "category", c.id);
    for (const r of file.routines ?? []) await mark(database, "routine", r.id);
  });
  return { exercises: file.exercises.length, workouts: file.workouts.length, routines: file.routines?.length ?? 0, runPlans: file.runPlans?.length ?? 0, runs: file.runs?.length ?? 0 };
}

/** Made-up data for trying the app; it is never sent to a server. */
export async function loadDemo(database: TrainingDB = db) {
  const { demoData } = await import("./demo");
  return importFile(demoData(), database, false);
}

export async function exportFile(database: TrainingDB = db): Promise<ExportFile> {
  return {
    format: "personal-os/training",
    version: 2,
    exportedAt: nowIso(),
    exercises: await database.exercises.toArray(),
    workouts: await database.workouts.orderBy("startedAt").toArray(),
    categories: await database.categories.orderBy("position").toArray(),
    routines: await database.routines.orderBy("position").toArray(),
    runPlans: await database.runPlans.toArray(),
    runs: await database.runs.orderBy("startedAt").toArray(),
    settings: await getSettings(database),
  };
}

/** Remove everything on this device (the server copy is not touched). Default categories come back. */
export async function clearAll(database: TrainingDB = db) {
  await database.transaction("rw", allTables(database), async () => {
    for (const t of allTables(database)) await t.clear();
    const epoch = new Date(0).toISOString();
    await database.categories.bulkPut(DEFAULT_CATEGORIES.map((c, i) => ({ ...c, position: i, updatedAt: epoch })));
    await database.meta.put({ key: "categoriesSeeded", value: true });
  });
}
