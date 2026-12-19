import Dexie, { type EntityTable } from "dexie";
import { DEFAULT_CATEGORIES, type Category, type Exercise, type RecordKind, type Routine, type Run, type RunPlan, type Workout } from "./types";

/** A local change not yet sent to the server. `deleted` marks a removal. */
export interface Pending {
  key: string; // `${kind}:${id}`
  kind: RecordKind;
  id: string;
  deleted: boolean;
  at: string;
}

export interface Meta {
  key: string;
  value: unknown;
}

export class TrainingDB extends Dexie {
  exercises!: EntityTable<Exercise, "id">;
  workouts!: EntityTable<Workout, "id">;
  categories!: EntityTable<Category, "id">;
  routines!: EntityTable<Routine, "id">;
  runPlans!: EntityTable<RunPlan, "id">;
  runs!: EntityTable<Run, "id">;
  meta!: EntityTable<Meta, "key">;
  pending!: EntityTable<Pending, "key">;

  constructor(name = "personal-os") {
    super(name);
    this.version(1).stores({
      exercises: "id, name, category",
      workouts: "id, startedAt, endedAt",
    });
    this.version(2)
      .stores({
        exercises: "id, name, category",
        workouts: "id, startedAt, endedAt, routineId",
        categories: "id, position",
        routines: "id, position",
        meta: "key",
        pending: "key, kind",
      })
      .upgrade(async (tx) => {
        await tx.table("exercises").toCollection().modify((e: Exercise) => {
          if (!e.type) e.type = e.isBodyweight ? "bodyweight_reps" : "weight_reps";
        });
      });
    // Version 3: run plans and run results. Existing tables are unchanged, so no data moves.
    this.version(3).stores({
      exercises: "id, name, category",
      workouts: "id, startedAt, endedAt, routineId",
      categories: "id, position",
      routines: "id, position",
      meta: "key",
      pending: "key, kind",
      runPlans: "id, date, kind",
      runs: "id, startedAt, planId, externalId",
    });
    this.on("populate", (tx) => {
      const now = new Date(0).toISOString();
      tx.table("categories").bulkAdd(DEFAULT_CATEGORIES.map((c, i) => ({ ...c, position: i, updatedAt: now })));
    });
    // Databases created by version 1 skip "populate": add the default categories once.
    this.on("ready", async () => {
      if ((await this.categories.count()) === 0 && !(await this.meta.get("categoriesSeeded"))) {
        const now = new Date(0).toISOString();
        await this.categories.bulkPut(DEFAULT_CATEGORIES.map((c, i) => ({ ...c, position: i, updatedAt: now })));
      }
      await this.meta.put({ key: "categoriesSeeded", value: true });
    });
  }
}

export const db = new TrainingDB();
