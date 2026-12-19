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
  /** Calendar days (planned runs, matching) follow this IANA time zone. Default Europe/Budapest. */
  timeZone?: string;
  /** For heart-rate zones on run plans; optional. */
  maxHr?: number;
  thresholdHr?: number;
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
  runPlans?: RunPlan[];
  runs?: Run[];
}

/** Kinds of records that sync with the server. */
export type RecordKind = "exercise" | "workout" | "category" | "routine" | "settings" | "runPlan" | "run";

// --- Running ------------------------------------------------------------------------------
// Metres, seconds, seconds per kilometre. Plan dates are local calendar dates (YYYY-MM-DD); timestamps UTC.
// The server keeps the same shapes (src/personal_os/running.py). No coordinates are stored anywhere.

export type PlanKind = "easy" | "long" | "recovery" | "intervals" | "threshold" | "sprints";
export const PLAN_KINDS: { id: PlanKind; label: string }[] = [
  { id: "easy", label: "Easy" }, { id: "long", label: "Long" }, { id: "recovery", label: "Recovery" },
  { id: "intervals", label: "Intervals" }, { id: "threshold", label: "Threshold" }, { id: "sprints", label: "Sprints" },
];

export type StepType = "warmup" | "run" | "recovery" | "rest" | "cooldown";
export const STEP_TYPES: { id: StepType; label: string }[] = [
  { id: "warmup", label: "Warm-up" }, { id: "run", label: "Run" }, { id: "recovery", label: "Recovery" },
  { id: "rest", label: "Rest" }, { id: "cooldown", label: "Cool-down" },
];

/** What to aim for. Pace is a range in seconds per km (fastS is the smaller number). */
export type StepTarget =
  | { kind: "pace"; fastS: number; slowS: number }
  | { kind: "hr"; zone: number }
  | { kind: "hr"; minBpm: number; maxBpm: number }
  | { kind: "rpe"; value: number }
  | { kind: "max" };

/** One step; the length is a duration (seconds) or a distance (metres), never both. */
export interface PlanStep {
  type: StepType;
  durationS?: number;
  distanceM?: number;
  target?: StepTarget;
  note?: string;
}

/** Steps done several times in a row. One level only: a block holds plain steps. */
export interface RepeatBlock {
  repeat: number;
  steps: PlanStep[];
}

export type PlanItem = PlanStep | RepeatBlock;

export interface RunPlan {
  id: string;
  name: string;
  kind: PlanKind;
  /** Local calendar date; absent for an undated template. */
  date?: string;
  notes?: string;
  steps: PlanItem[];
  updatedAt: string;
}

export type RunSource = "manual" | "fit" | "gpx" | "tcx";

export interface RunLap {
  distanceM: number;
  timeS: number;
  avgHr?: number;
}

export interface Run {
  id: string;
  planId?: string;
  name?: string;
  startedAt: string;
  distanceM: number;
  /** Moving time; elapsedS includes stops. At least one of them is set. */
  movingS?: number;
  elapsedS?: number;
  avgHr?: number;
  maxHr?: number;
  elevationGainM?: number;
  laps?: RunLap[];
  source: RunSource;
  /** Hash of the imported file; the same file never makes a second run. */
  externalId?: string;
  notes?: string;
  updatedAt: string;
}
