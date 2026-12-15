// Gym calculators. All inputs and outputs in kg unless noted.
import { estimate1RM } from "./stats";

/** Share of 1RM that can typically be lifted for n reps (inverse Epley), for n = 1..12. */
export function repMaxTable(oneRepMax: number): { reps: number; weight: number; pct: number }[] {
  return Array.from({ length: 12 }, (_, i) => {
    const reps = i + 1;
    const weight = reps === 1 ? oneRepMax : oneRepMax / (1 + reps / 30);
    return { reps, weight: Math.round(weight * 10) / 10, pct: Math.round((weight / oneRepMax) * 100) };
  });
}

export const oneRepMax = (weight: number, reps: number) => estimate1RM(weight, reps);

export const DEFAULT_PLATES = [25, 20, 15, 10, 5, 2.5, 1.25];

/** Plates for one side of the bar, heaviest first. `rest` is what could not be loaded. */
export function platesPerSide(target: number, bar = 20, plates = DEFAULT_PLATES, pairsEach = 10): { plates: number[]; rest: number } {
  let side = Math.round(((target - bar) / 2) * 1000) / 1000;
  const out: number[] = [];
  if (side <= 0) return { plates: out, rest: Math.max(0, target < bar ? 0 : side * 2) };
  for (const p of [...plates].sort((a, b) => b - a)) {
    let n = 0;
    while (side >= p - 1e-9 && n < pairsEach) { out.push(p); side = Math.round((side - p) * 1000) / 1000; n++; }
  }
  return { plates: out, rest: Math.round(side * 2 * 1000) / 1000 };
}

/** A simple warm-up ramp to a working weight: empty bar, then about 40, 60, 80 and 90 %. */
export function warmupSets(working: number, bar = 20, step = 2.5): { weight: number; reps: number }[] {
  const round = (w: number) => Math.max(bar, Math.round(w / step) * step);
  const ramp: [number, number][] = [[0.4, 5], [0.6, 3], [0.8, 2], [0.9, 1]];
  const sets = [{ weight: bar, reps: 10 }, ...ramp.map(([p, reps]) => ({ weight: round(working * p), reps }))];
  return sets.filter((s, i) => s.weight < working && (i === 0 || s.weight > sets[i - 1].weight));
}
