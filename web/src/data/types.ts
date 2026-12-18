// Data model stored on the device. Weights in kg, distances in metres, durations in seconds,
// timestamps as UTC ISO strings.

export interface Category {
  id: string;
  name: string;
  position: number;
  updatedAt: string;
}

/** Built-in categories, created on first run. They can be renamed, reordered or deleted like any other. */
export const DEFAULT_CATEGORIES: { id: string; name: string }[] = [
  { id: "abs", name: "Abs" },
  { id: "back", name: "Back" },
  { id: "biceps", name: "Biceps" },
  { id: "cardio", name: "Cardio" },
  { id: "chest", name: "Chest" },
  { id: "full-body", name: "Full body" },
  { id: "legs", name: "Legs" },
  { id: "shoulders", name: "Shoulders" },
  { id: "triceps", name: "Triceps" },
  { id: "other", name: "Other" },
];

/**
 * What a set of this exercise records.
 * - weight_reps: load and reps (barbell, dumbbell, machine)
 * - bodyweight_reps: bodyweight plus optional added load ("+kg")
 * - assisted_bodyweight: bodyweight minus assistance ("−kg"), e.g. assisted pull-up
 * - reps_only: reps without load
 * - duration: time only (plank)
 * - distance_duration: distance and time (running, rowing)
 */
export type ExerciseType = "weight_reps" | "bodyweight_reps" | "assisted_bodyweight" | "reps_only" | "duration" | "distance_duration";

export const EXERCISE_TYPES: { id: ExerciseType; label: string; detail: string }[] = [
  { id: "weight_reps", label: "Strength training", detail: "Weight, reps" },
  { id: "bodyweight_reps", label: "Bodyweight strength training", detail: "Added weight, reps" },
  { id: "assisted_bodyweight", label: "Assisted bodyweight", detail: "Assistance weight, reps" },
  { id: "reps_only", label: "Reps only", detail: "Reps" },
  { id: "duration", label: "Duration", detail: "Time" },
  { id: "distance_duration", label: "Cardio", detail: "Distance, time" },
];

export interface Exercise {
  id: string;
  name: string;
  category: string;
  type: ExerciseType;
  /** Kept for files written before exercise types existed; true for bodyweight types. */
  isBodyweight: boolean;
  /** Single arm / single leg: volume counts the load twice. */
  unilateral?: boolean;
  /** Share of bodyweight that counts towards volume for bodyweight types (0–1). Default 1. */
  bodyweightFactor?: number;
  /** A variant (e.g. pause squat) keeps its own records but belongs to its base lift. */
  variantOf?: string;
  notes?: string;
  updatedAt?: string;
}

export type SetType = "normal" | "warmup" | "drop" | "failure";

export interface WorkoutSet {
  id: string;
  type: SetType;
  weightKg: number | null;
  reps: number | null;
  durationS?: number | null;
  distanceM?: number | null;
  rpe?: number | null;
  notes?: string;
  needsReview?: boolean;
  /** Values copied from an earlier workout and not confirmed yet; cleared when the set is edited. */
  prefilled?: boolean;
}

export interface ExerciseBlock {
  id: string;
  exerciseId: string;
  note?: string;
  /** Blocks next to each other with the same supersetId are done as a superset. */
  supersetId?: string;
  sets: WorkoutSet[];
}

/** Where the prefilled weights and reps of a routine workout come from. */
export type TargetMode = "latest" | "routine";

export interface Workout {
  id: string;
  name: string;
  startedAt: string;
  endedAt: string | null; // null while the workout is in progress
  bodyweightKg: number | null;
  notes?: string;
  blocks: ExerciseBlock[];
  routineId?: string;
  updatedAt: string;
}

export interface RoutineExercise {
  id: string;
  exerciseId: string;
  warmupSets: number;
  sets: number;
  note?: string;
  supersetId?: string;
}

export interface Routine {
  id: string;
  name: string;
  notes?: string;
  targetMode: TargetMode;
  position: number;
  exercises: RoutineExercise[];
  updatedAt: string;
}

export type WeightUnit = "kg" | "lb";

export interface Settings {
  unit: WeightUnit;
  /** Default rest timer length in seconds. */
  restSeconds: number;
  /** Start the rest timer when a set's reps are entered. */
  autoRest: boolean;
  /** Step of the − / + keys on the weight keypad, in kg. */
  weightStepKg: number;
  updatedAt: string;
}

export const DEFAULT_SETTINGS: Settings = { unit: "kg", restSeconds: 120, autoRest: false, weightStepKg: 2.5, updatedAt: "1970-01-01T00:00:00.000Z" };

/** File format written by `pos export` and by the app's own export. Version 1 files are still read. */
export interface ExportFile {
  format: "personal-os/training";
  version: 1 | 2;
  exportedAt: string;
  exercises: Exercise[];
  workouts: Workout[];
  categories?: Category[];
  routines?: Routine[];
  settings?: Settings;
}

/** Kinds of records that sync with the server. */
export type RecordKind = "exercise" | "workout" | "category" | "routine" | "settings";
