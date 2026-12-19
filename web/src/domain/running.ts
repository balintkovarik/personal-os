// Run plans and runs: formatting, totals, plan vs actual and matching. The same rules live on the server in
// src/personal_os/running.py (used by the MCP tools); tests/test_running.py and web/tests/running.test.ts check the same cases.
import { newId, nowIso } from "../data/ids";
import type { PlanItem, PlanKind, PlanStep, RepeatBlock, Run, RunLap, RunPlan, Settings, StepTarget, StepType } from "../data/types";

export const DEFAULT_TZ = "Europe/Budapest";
export const PACE_RANGE = [120, 1200] as const; // 2:00 to 20:00 per km
export const MAX_REPEAT = 50;
export const STRUCTURED: PlanKind[] = ["intervals", "threshold", "sprints"];

export const isBlock = (i: PlanItem): i is RepeatBlock => "repeat" in i;

// --- Formatting -------------------------------------------------------------------------------

export function formatPace(secPerKm: number): string {
  const s = Math.round(secPerKm);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "4:15" or "m:ss" for a pace; returns null when the text is not a pace. Also accepts plain seconds like "255". */
export function parsePace(text: string): number | null {
  const t = text.trim().replace(/\/km$/, "");
  const m = /^(\d{1,2}):([0-5]\d)$/.exec(t);
  const v = m ? Number(m[1]) * 60 + Number(m[2]) : /^\d{3,4}$/.test(t) ? Number(t) : null;
  return v !== null && v >= PACE_RANGE[0] && v <= PACE_RANGE[1] ? v : null;
}

export function formatDurationS(s: number): string {
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (h) return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  if (sec === 0) return `${m} min`;
  return m ? `${m}:${String(sec).padStart(2, "0")}` : `${sec} s`;
}

/** Clock style for results: 25:42 or 1:05:30. */
export function formatClockS(s: number): string {
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

/** Parses "25:42", "1:05:30" or "45" (minutes) into seconds. */
export function parseClock(text: string): number | null {
  const t = text.trim();
  if (/^\d+$/.test(t)) return Number(t) * 60;
  const m = /^(?:(\d+):)?(\d{1,2}):([0-5]\d)$/.exec(t);
  if (!m) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

export function formatDistance(m: number): string {
  if (m >= 1000) return `${(Math.round(m / 10) / 100).toString()} km`;
  return `${Math.round(m)} m`;
}

export function describeTarget(t?: StepTarget): string {
  if (!t) return "";
  if (t.kind === "pace") return t.fastS === t.slowS ? `${formatPace(t.fastS)}/km` : `${formatPace(t.fastS)}-${formatPace(t.slowS)}/km`;
  if (t.kind === "hr") return "zone" in t ? `HR zone ${t.zone}` : `HR ${t.minBpm}-${t.maxBpm} bpm`;
  if (t.kind === "rpe") return `RPE ${t.value}`;
  return "max effort";
}

export const STEP_LABEL: Record<StepType, string> = { warmup: "warm-up", run: "run", recovery: "recovery", rest: "rest", cooldown: "cool-down" };

export function stepLength(s: PlanStep): string {
  return s.distanceM !== undefined ? formatDistance(s.distanceM) : formatDurationS(s.durationS ?? 0);
}

export function describeStep(s: PlanStep): string {
  const tgt = describeTarget(s.target);
  return `${stepLength(s)} ${STEP_LABEL[s.type]}${tgt ? ` at ${tgt}` : ""}${s.note ? ` (${s.note})` : ""}`;
}

export function describeItem(i: PlanItem): string {
  return isBlock(i) ? `${i.repeat} x [${i.steps.map(describeStep).join("; ")}]` : describeStep(i);
}

export function expand(items: PlanItem[]): PlanStep[] {
  return items.flatMap((i) => (isBlock(i) ? Array.from({ length: i.repeat }, () => i.steps).flat() : [i]));
}

export interface PlanTotals {
  durationS: number | null;
  distanceM: number | null;
}

/** Planned duration and distance. A step with a pace target is converted at the middle of its range; null when some
 *  step has neither a pace nor the other measure (so the total would be too low to compare). */
export function plannedTotals(items: PlanItem[]): PlanTotals {
  let dist = 0, dur = 0, completeD = true, completeT = true;
  for (const s of expand(items)) {
    const pace = s.target?.kind === "pace" ? (s.target.fastS + s.target.slowS) / 2 : null;
    if (s.distanceM !== undefined) {
      dist += s.distanceM;
      if (pace) dur += (s.distanceM / 1000) * pace; else completeT = false;
    } else {
      dur += s.durationS ?? 0;
      if (pace) dist += ((s.durationS ?? 0) / pace) * 1000; else completeD = false;
    }
  }
  return { durationS: completeT ? Math.round(dur) : null, distanceM: completeD ? Math.round(dist) : null };
}

// --- Building plans ---------------------------------------------------------------------------

export function createPlan(kind: PlanKind = "easy", date?: string): RunPlan {
  return { id: newId(), name: "New run", kind, ...(date ? { date } : {}), steps: [{ type: "run", distanceM: 5000 }], updatedAt: nowIso() };
}

export function duplicatePlan(p: RunPlan): RunPlan {
  const { date: _date, ...rest } = p; // a copy is an undated template until the user picks a day
  return { ...rest, id: newId(), name: `${p.name} (copy)`, updatedAt: nowIso() };
}

/** Problems that would stop a plan from syncing (the server checks the same). Empty list means valid. */
export function planProblems(p: RunPlan): string[] {
  const out: string[] = [];
  if (!p.name.trim()) out.push("Give the plan a name.");
  if (p.steps.length === 0) out.push("Add at least one step.");
  if (p.steps.length > 30) out.push("At most 30 steps or blocks.");
  const check = (s: PlanStep, where: string) => {
    const len = s.distanceM ?? s.durationS;
    if (!len || len <= 0) out.push(`${where}: set a length.`);
    if (s.target?.kind === "pace") {
      const { fastS, slowS } = s.target;
      if (fastS < PACE_RANGE[0] || slowS > PACE_RANGE[1]) out.push(`${where}: pace must be between 2:00 and 20:00 per km.`);
      if (fastS > slowS) out.push(`${where}: the fast pace must be quicker than the slow pace.`);
    }
    if (s.target?.kind === "hr" && "minBpm" in s.target && s.target.minBpm > s.target.maxBpm) out.push(`${where}: lowest heart rate is above the highest.`);
  };
  p.steps.forEach((i, n) => {
    if (isBlock(i)) {
      if (i.repeat < 2 || i.repeat > MAX_REPEAT) out.push(`Block ${n + 1}: repeat 2 to ${MAX_REPEAT} times.`);
      if (i.steps.length === 0) out.push(`Block ${n + 1}: add a step.`);
      if (i.steps.length > 12) out.push(`Block ${n + 1}: at most 12 steps.`);
      i.steps.forEach((s, j) => check(s, `Block ${n + 1}, step ${j + 1}`));
    } else check(i, `Step ${n + 1}`);
  });
  if (expand(p.steps).length > 400) out.push("Too many steps once repeats are counted.");
  return out;
}

// --- Heart-rate zones -----------------------------------------------------------------------------

/** Five zones as a share of max heart rate (50-60-70-80-90-100 %). Without a max, five zones from the threshold heart
 *  rate (below 85, 85-89, 90-94, 95-99, 100 % and up). null when neither is set. */
export function hrBounds(t: Extract<StepTarget, { kind: "hr" }>, s: Pick<Settings, "maxHr" | "thresholdHr">): [number, number] | null {
  if ("minBpm" in t) return [t.minBpm, t.maxBpm];
  if (s.maxHr) { const e = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0]; return [Math.round(s.maxHr * e[t.zone - 1]), Math.round(s.maxHr * e[t.zone])]; }
  if (s.thresholdHr) { const e = [0.65, 0.85, 0.9, 0.95, 1.0, 1.06]; return [Math.round(s.thresholdHr * e[t.zone - 1]), Math.round(s.thresholdHr * e[t.zone])]; }
  return null;
}

// --- Plan vs actual -----------------------------------------------------------------------------

export type Status = "on_target" | "faster" | "slower" | "shorter" | "longer" | "above" | "below" | "unknown" | "no_target" | "mixed";
const DIST_TOL = 0.05, TIME_TOL = 0.05, PACE_SLACK = 3;

export const runTime = (r: Pick<Run, "movingS" | "elapsedS">) => r.movingS || r.elapsedS || undefined;
export function actualPace(r: Run): number | undefined {
  const t = runTime(r);
  return t && r.distanceM ? t / (r.distanceM / 1000) : undefined;
}

const paceStatus = (pace: number, fast: number, slow: number): Status => (pace < fast - PACE_SLACK ? "faster" : pace > slow + PACE_SLACK ? "slower" : "on_target");

export interface StepResult { index: number; step: PlanStep; lap: RunLap; status: Status; judgedOn: string }
export interface Comparison {
  headline: Status;
  distance: { plannedM: number | null; actualM: number; diffPct?: number; status: Status };
  time: { plannedS: number | null; actualS?: number; diffPct?: number; status: Status };
  pace: { plannedFastS?: number; plannedSlowS?: number; actualS?: number; status: Status };
  hr: { avg?: number; max?: number; targetMin?: number; targetMax?: number; status: Status };
  steps: StepResult[] | null;
}

function stepStatus(step: PlanStep, lap: RunLap, hr: Pick<Settings, "maxHr" | "thresholdHr">): [Status, string] {
  const t = step.target;
  const lapPace = lap.distanceM > 0 && lap.timeS ? lap.timeS / (lap.distanceM / 1000) : undefined;
  if (t?.kind === "pace" && lapPace) return [paceStatus(lapPace, t.fastS, t.slowS), "pace"];
  if (t?.kind === "hr" && lap.avgHr) {
    const b = hrBounds(t, hr);
    if (b) return [lap.avgHr < b[0] ? "below" : lap.avgHr > b[1] ? "above" : "on_target", "heart rate"];
  }
  if (step.distanceM && lap.distanceM) { const d = lap.distanceM / step.distanceM - 1; return [Math.abs(d) <= 0.1 ? "on_target" : d > 0 ? "longer" : "shorter", "distance"]; }
  if (step.durationS && lap.timeS) { const d = lap.timeS / step.durationS - 1; return [Math.abs(d) <= 0.1 ? "on_target" : d > 0 ? "longer" : "shorter", "time"]; }
  return ["no_target", ""];
}

export function comparePlan(plan: RunPlan, run: Run, hr: Pick<Settings, "maxHr" | "thresholdHr"> = {}): Comparison {
  const totals = plannedTotals(plan.steps);
  const flat = expand(plan.steps);
  const actualT = runTime(run);

  let distance: Comparison["distance"] = { plannedM: totals.distanceM, actualM: run.distanceM, status: "unknown" };
  if (totals.distanceM) {
    const d = run.distanceM / totals.distanceM - 1;
    distance = { ...distance, diffPct: Math.round(d * 1000) / 10, status: Math.abs(d) <= DIST_TOL ? "on_target" : d > 0 ? "longer" : "shorter" };
  }
  let time: Comparison["time"] = { plannedS: totals.durationS, actualS: actualT, status: "unknown" };
  if (totals.durationS && actualT) {
    const d = actualT / totals.durationS - 1;
    time = { ...time, diffPct: Math.round(d * 1000) / 10, status: Math.abs(d) <= TIME_TOL ? "on_target" : d > 0 ? "slower" : "faster" };
  }

  // Pace: only for steady plans, where every step is a running step sharing one pace range.
  const runSteps = flat.filter((s) => s.type === "run");
  const ranges = new Set(runSteps.filter((s) => s.target?.kind === "pace").map((s) => { const t = s.target as { fastS: number; slowS: number }; return `${t.fastS}-${t.slowS}`; }));
  const ap = actualPace(run);
  let pace: Comparison["pace"] = { actualS: ap ? Math.round(ap) : undefined, status: "unknown" };
  if (ranges.size === 1 && runSteps.length === flat.length && runSteps.every((s) => s.target?.kind === "pace") && ap) {
    const [fast, slow] = [...ranges][0].split("-").map(Number);
    pace = { plannedFastS: fast, plannedSlowS: slow, actualS: Math.round(ap), status: paceStatus(ap, fast, slow) };
  }

  // Heart rate: one shared heart-rate target for all running steps.
  const hrTargets = runSteps.filter((s) => s.target?.kind === "hr").map((s) => s.target as Extract<StepTarget, { kind: "hr" }>);
  let hrOut: Comparison["hr"] = { avg: run.avgHr, max: run.maxHr, status: "unknown" };
  if (hrTargets.length && hrTargets.length === runSteps.length && run.avgHr) {
    const bounds = new Set(hrTargets.map((t) => JSON.stringify(hrBounds(t, hr))));
    const [first] = [...bounds];
    if (bounds.size === 1 && first !== "null") {
      const [lo, hi] = JSON.parse(first) as [number, number];
      hrOut = { ...hrOut, targetMin: lo, targetMax: hi, status: run.avgHr < lo ? "below" : run.avgHr > hi ? "above" : "on_target" };
    }
  }

  const laps = run.laps ?? [];
  let steps: StepResult[] | null = null;
  if (laps.length && laps.length === flat.length) {
    steps = flat.map((step, index) => { const [status, judgedOn] = stepStatus(step, laps[index], hr); return { index, step, lap: laps[index], status, judgedOn }; });
  }

  let distS = distance.status;
  let speedS: Status = pace.status !== "unknown" ? pace.status : time.status;
  if (steps) {
    const judged = steps.map((x) => x.status).filter((x) => x !== "no_target");
    const off = judged.filter((x) => x !== "on_target");
    speedS = off.length === 0 ? "on_target" : new Set(off).size === 1 ? off[0] : "mixed";
    if (["longer", "shorter", "above", "below"].includes(speedS) && distS === "unknown") distS = speedS;
  }
  const known = [distS, speedS].filter((x) => x !== "unknown");
  const neutral = (x: Status) => x === "unknown" || x === "on_target";
  let headline: Status;
  if (known.length === 0 && hrOut.status === "unknown") headline = "no_target";
  else if (known.every((x) => x === "on_target") && (hrOut.status === "unknown" || hrOut.status === "on_target")) headline = "on_target";
  else if (neutral(distS) && !neutral(speedS)) headline = speedS;
  else if (neutral(speedS) && !neutral(distS)) headline = distS;
  else if (known.length === 0) headline = hrOut.status;
  else headline = "mixed";
  return { headline, distance, time, pace, hr: hrOut, steps };
}

export const STATUS_TEXT: Record<Status, string> = {
  on_target: "On target", faster: "Faster than planned", slower: "Slower than planned", shorter: "Shorter than planned", longer: "Longer than planned",
  above: "Above the target", below: "Below the target", unknown: "No target to compare", no_target: "No target to compare", mixed: "Mixed",
};

// --- Matching ------------------------------------------------------------------------------------

function validZone(tz?: string): string {
  if (!tz) return DEFAULT_TZ;
  try { new Intl.DateTimeFormat("en-CA", { timeZone: tz }); return tz; } catch { return DEFAULT_TZ; }
}

/** The calendar date (YYYY-MM-DD) of an instant in a time zone. */
export function localDate(iso: string, tz?: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: validZone(tz), year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

/** Whether laps vary in pace like intervals; undefined when there are too few laps to tell. */
export function looksStructured(run: Run): boolean | undefined {
  const paces = (run.laps ?? []).filter((l) => l.distanceM >= 50 && l.timeS > 0).map((l) => l.timeS / (l.distanceM / 1000));
  if (paces.length < 4) return undefined;
  const mean = paces.reduce((a, b) => a + b, 0) / paces.length;
  const sd = Math.sqrt(paces.reduce((a, b) => a + (b - mean) ** 2, 0) / paces.length);
  return sd / mean > 0.12;
}

export interface Match { planId: string; name: string; others: string[] }

/** The plan a run most likely belongs to: planned for the run's local date, not done by another run yet, nearest in
 *  distance (or duration). A plan whose type clearly disagrees with the laps ranks after one that agrees. */
export function proposePlan(run: Pick<Run, "startedAt" | "distanceM" | "movingS" | "elapsedS" | "laps">, plans: RunPlan[], linkedPlanIds: Set<string>, tz?: string): Match | null {
  const day = localDate(run.startedAt, tz);
  const structured = looksStructured(run as Run);
  const ranked: { clash: boolean; gap: number; plan: RunPlan }[] = [];
  for (const p of plans) {
    if (p.date !== day || linkedPlanIds.has(p.id)) continue;
    const t = plannedTotals(p.steps);
    const rt = runTime(run);
    const gap = t.distanceM ? Math.abs(run.distanceM / t.distanceM - 1) : t.durationS && rt ? Math.abs(rt / t.durationS - 1) : 1;
    ranked.push({ clash: structured !== undefined && STRUCTURED.includes(p.kind) !== structured, gap, plan: p });
  }
  if (!ranked.length) return null;
  ranked.sort((a, b) => Number(a.clash) - Number(b.clash) || a.gap - b.gap || a.plan.name.localeCompare(b.plan.name));
  return { planId: ranked[0].plan.id, name: ranked[0].plan.name, others: ranked.slice(1).map((r) => r.plan.id) };
}

/** Plans that a run could be linked to by hand: any live plan, the one planned for its day first. */
export function linkChoices(run: Pick<Run, "startedAt">, plans: RunPlan[], tz?: string): RunPlan[] {
  const day = localDate(run.startedAt, tz);
  return [...plans].sort((a, b) => Number(b.date === day) - Number(a.date === day) || (b.date ?? "").localeCompare(a.date ?? ""));
}

export const todayLocal = (tz?: string, now = new Date()) => localDate(now.toISOString(), tz);

/** The UTC instant of a local date and time (HH:MM) in a time zone, as an ISO string. */
export function zonedToUtc(date: string, time: string, tz?: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const wanted = Date.UTC(y, m - 1, d, hh, mm);
  const zone = validZone(tz);
  const offset = (t: number) => {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(t));
    const g = (k: string) => Number(parts.find((p) => p.type === k)!.value);
    return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - t;
  };
  let t = wanted - offset(wanted);
  t = wanted - offset(t);
  return new Date(t).toISOString();
}

export const isValidTimeZone = (tz: string) => { try { new Intl.DateTimeFormat("en-CA", { timeZone: tz }); return true; } catch { return false; } };

/** "Tue 3 Mar" for a calendar date string (no time zone involved). */
export function formatPlanDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}
