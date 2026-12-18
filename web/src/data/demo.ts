// Made-up sample data for trying the app, tests and screenshots. Not anyone's real training.
import type { Exercise, ExportFile, Routine, Workout } from "./types";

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
  return { format: "personal-os/training", version: 2, exportedAt: now.toISOString(), exercises: demoExercises, workouts, routines };
}
