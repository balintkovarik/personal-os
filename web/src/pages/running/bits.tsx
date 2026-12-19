import type { Run, RunPlan } from "../../data/types";
import { actualPace, describeItem, formatClockS, formatDistance, formatPace, runTime, STATUS_TEXT, type Status } from "../../domain/running";
import s from "./running.module.css";

export const statusTone = (st: Status) => (st === "on_target" ? s.ok : st === "unknown" || st === "no_target" ? s.dim : s.off);

export function StatusChip({ status }: { status: Status }) {
  const cls = status === "on_target" ? s.chipOk : status === "unknown" || status === "no_target" ? s.chipNeutral : s.chipOff;
  return <span className={`${s.chip} ${cls}`}>{STATUS_TEXT[status]}</span>;
}

/** The steps of a plan, one line each; repeat blocks on one line. */
export function StepLines({ plan }: { plan: RunPlan }) {
  return <ul className={s.stepLines}>{plan.steps.map((i, n) => <li key={n}>{describeItem(i)}</li>)}</ul>;
}

/** "6.2 km in 38:10 (6:09/km)" for a run. */
export function runSummary(r: Run): string {
  const t = runTime(r);
  const p = actualPace(r);
  return `${formatDistance(r.distanceM)}${t ? ` in ${formatClockS(t)}` : ""}${p ? ` (${formatPace(p)}/km)` : ""}`;
}
