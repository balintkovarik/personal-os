// Made-up sample data for trying the app, tests and screenshots. Not anyone's real training.
import { todayLocal } from "../domain/running";
import type { Exercise, ExportFile, PlanStep, Routine, Run, RunLap, RunPlan, Workout } from "./types";

const ex = (id: string, name: string, category: string, isBodyweight = false): Exercise =>
  ({ id, name, category, isBodyweight, type: isBodyweight ? "bodyweight_reps" : "weight_reps" });

export const demoExercises: Exercise[] = [
  ex("squat", "Squat", "legs"),
  ex("front-squat", "Front Squat", "legs"),
  ex("deadlift", "Deadlift", "back"),
  ex("bench-press", "Bench Press", "chest"),
  ex("overhead-press", "Overhead Press", "shoulders"),
  ex("barbell-row", "Barbell Row", "back"),
  ex("pull-up", "Pull-Up", "back", true),
  ex("dumbbell-lateral-raise", "Dumbbell Lateral Raise", "shoulders"),
  ex("calf-raise", "Calf Raise", "legs"),
  ex("leg-curl", "Leg Curl", "legs"),
  ex("triceps-extension", "Triceps Extension", "triceps"),
  ex("dumbbell-curl", "Dumbbell Curl", "biceps"),
  ex("leg-raise", "Leg Raise", "abs", true),
];

type Plan = [string, [number, number][]][];
const A: Plan = [["squat", [[60, 8], [70, 6], [70, 6]]], ["bench-press", [[50, 8], [55, 6], [55, 6]]], ["barbell-row", [[45, 10], [45, 10]]], ["calf-raise", [[40, 12], [40, 12]]]];
const B: Plan = [["deadlift", [[80, 5], [90, 5]]], ["overhead-press", [[30, 8], [30, 8]]], ["pull-up", [[0, 8], [0, 7]]], ["dumbbell-curl", [[12, 10]]], ["leg-raise", [[0, 15]]]];

export function demoData(now = new Date()): ExportFile {
  const workouts: Workout[] = [];
  for (let i = 0; i < 10; i++) {
    const start = new Date(now);
    start.setDate(start.getDate() - (i * 3 + 2));
    start.setHours(18, 10, 0, 0);
    const end = new Date(start.getTime() + (50 + (i % 3) * 7) * 60000);
    const plan = i % 2 ? B : A;
    const bump = (10 - i) * 1.25;
    workouts.push({
      id: `demo-${i}`,
      name: i % 2 ? "Day B" : "Day A",
      routineId: i % 2 ? "demo-routine-b" : "demo-routine-a",
      bodyweightKg: 80 - i * 0.2,
      startedAt: start.toISOString(),
      endedAt: end.toISOString(),
      updatedAt: end.toISOString(),
      blocks: plan.map(([exerciseId, sets], bi) => ({
        id: `demo-${i}-${bi}`,
        exerciseId,
        sets: sets.map(([kg, reps], si) => ({
          id: `demo-${i}-${bi}-${si}`,
          type: "normal" as const,
          weightKg: kg ? Math.round((kg + bump) / 2.5) * 2.5 : 0,
          reps,
        })),
      })),
    });
  }
  const routine = (id: string, name: string, plan: Plan, position: number): Routine => ({
    id, name, position, targetMode: "latest", updatedAt: now.toISOString(),
    exercises: plan.map(([exerciseId, sets], i) => ({ id: `${id}-${i}`, exerciseId, warmupSets: 0, sets: sets.length })),
  });
  const routines = [routine("demo-routine-a", "Day A", A, 0), routine("demo-routine-b", "Day B", B, 1)];
  return { format: "personal-os/training", version: 2, exportedAt: now.toISOString(), exercises: demoExercises, workouts, routines, ...demoRunning(now) };
}

const pace = (fastS: number, slowS: number) => ({ kind: "pace" as const, fastS, slowS });
const dayOffset = (now: Date, days: number) => todayLocal(undefined, new Date(now.getTime() + days * 86400000));

/** Made-up run plans and runs. Dated relative to `now`: one plan for today, a finished interval session two days ago. */
export function demoRunning(now = new Date()): { runPlans: RunPlan[]; runs: Run[] } {
  const at = now.toISOString();
  const reps: PlanStep[] = [{ type: "run", distanceM: 400, target: pace(255, 265) }, { type: "recovery", durationS: 90 }];
  const intervals: RunPlan = {
    id: "demo-plan-intervals", name: "6 x 400 m", kind: "intervals", date: dayOffset(now, -2), updatedAt: at,
    notes: "Smooth and controlled. Last rep not slower than the first.",
    steps: [{ type: "warmup", durationS: 900 }, { repeat: 6, steps: reps }, { type: "cooldown", durationS: 600 }],
  };
  const threshold: RunPlan = {
    id: "demo-plan-threshold", name: "3 x 8 min threshold", kind: "threshold", date: dayOffset(now, 0), updatedAt: at,
    steps: [{ type: "warmup", durationS: 900 }, { repeat: 3, steps: [{ type: "run", durationS: 480, target: { kind: "hr", zone: 4 } }, { type: "recovery", durationS: 120 }] }, { type: "cooldown", durationS: 600 }],
  };
  const easy: RunPlan = {
    id: "demo-plan-easy", name: "Easy 6 km", kind: "easy", updatedAt: at,
    steps: [{ type: "run", distanceM: 6000, target: pace(370, 390) }],
  };
  const laps: RunLap[] = [{ distanceM: 2400, timeS: 900, avgHr: 140 }];
  for (let i = 0; i < 6; i++) laps.push({ distanceM: 400, timeS: i < 5 ? 104 : 118, avgHr: 170 }, { distanceM: 200, timeS: 90, avgHr: 150 });
  laps.push({ distanceM: 1600, timeS: 600, avgHr: 142 });
  const start = new Date(`${dayOffset(now, -2)}T08:00:00Z`);
  const total = laps.reduce((a, l) => a + l.timeS, 0);
  const run: Run = {
    id: "demo-run-intervals", planId: "demo-plan-intervals", startedAt: start.toISOString(), distanceM: laps.reduce((a, l) => a + l.distanceM, 0),
    movingS: total, elapsedS: total + 40, avgHr: 152, maxHr: 178, elevationGainM: 24, laps, source: "manual", updatedAt: at,
  };
  const free: Run = {
    id: "demo-run-easy", startedAt: new Date(`${dayOffset(now, -5)}T07:30:00Z`).toISOString(), distanceM: 7200, movingS: 2700, avgHr: 141, maxHr: 156,
    source: "manual", updatedAt: at,
  };
  return { runPlans: [intervals, threshold, easy], runs: [run, free] };
}
