// History, charts and personal records of one exercise. Used on the exercise page and inside a workout.
import { Star } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useSettings } from "../../app/settings";
import type { Exercise, WeightUnit, Workout } from "../../data/types";
import { formatLongDate, formatSet, formatShortDate } from "../../domain/format";
import {
  exerciseHistory, exerciseRecords, exerciseSeries, METRICS, movingAverage, prSetIds,
  type Grouping, type Metric, type RecordEntry,
} from "../../domain/stats";
import { distanceToText, formatDurationS, formatMass, formatNumber, formatWeightIn, toDisplay } from "../../domain/units";
import { LineChart, BarChart } from "../../ui/charts";
import { Segmented } from "../../ui/controls";
import { EmptyState, SectionHeader } from "../../ui/layout";
import s from "./insights.module.css";

export type InsightTab = "history" | "charts" | "records";

export function InsightTabs({ value, onChange }: { value: InsightTab; onChange: (t: InsightTab) => void }) {
  return (
    <Segmented label="View" value={value} onChange={onChange}
      options={[{ value: "history", label: "History" }, { value: "charts", label: "Charts" }, { value: "records", label: "Records" }]} />
  );
}

export function ExerciseHistory({ exercise, workouts, onOpenWorkout }: { exercise: Exercise; workouts: Workout[]; onOpenWorkout?: (id: string) => void }) {
  const { unit } = useSettings();
  const sessions = useMemo(() => exerciseHistory(workouts, exercise.id), [workouts, exercise.id]);
  const [limit, setLimit] = useState(30);
  if (!sessions.length) return <EmptyState title="No history yet">Sets you log for {exercise.name} show up here.</EmptyState>;
  return (
    <div className={s.stack}>
      {sessions.slice(0, limit).map(({ workout, sets }) => {
        const prs = prSetIds(workouts, workout, exercise);
        let n = 0;
        return (
          <button key={workout.id} type="button" className={s.session} onClick={() => onOpenWorkout?.(workout.id)}>
            <div className={s.sessionHead}>
              <span className={s.sessionName}>{workout.name}</span>
              <span>{formatLongDate(workout.startedAt)}</span>
            </div>
            {sets.map((set) => (
              <div key={set.id} className={s.setLine}>
                <span className={s.setIndex}>{set.type === "warmup" ? "W" : set.type === "drop" ? "D" : set.type === "failure" ? "F" : ++n}</span>
                <span>{formatSet(set, exercise, unit)}{set.rpe ? ` @ ${set.rpe}` : ""}</span>
                {prs.has(set.id) && <span className={s.star} title="Personal record"><Star size={14} aria-label="Personal record" /></span>}
                {set.notes && <span className={s.setNote}>{set.notes}</span>}
              </div>
            ))}
          </button>
        );
      })}
      {sessions.length > limit && <button type="button" className={s.session} onClick={() => setLimit(limit + 30)}>Show more</button>}
    </div>
  );
}

const RANGES: { id: string; label: string; days: number }[] = [
  { id: "1m", label: "1M", days: 31 },
  { id: "3m", label: "3M", days: 92 },
  { id: "6m", label: "6M", days: 183 },
  { id: "1y", label: "1Y", days: 366 },
  { id: "all", label: "All", days: Infinity },
];

export function metricFormatter(metric: Metric, unit: WeightUnit): (v: number) => string {
  switch (metric) {
    case "e1rm": case "maxWeight": return (v) => `${formatWeightIn(v, unit)}`;
    case "volume": return (v) => formatMass(v, unit).replace(` ${unit}`, "");
    case "duration": return (v) => formatDurationS(v);
    case "distance": return (v) => distanceToText(v);
    default: return (v) => formatNumber(Math.round(v * 10) / 10);
  }
}

export function metricUnit(metric: Metric, unit: WeightUnit): string {
  if (metric === "e1rm" || metric === "maxWeight" || metric === "volume") return unit;
  if (metric === "distance") return "km";
  return "";
}

/** Axis labels: "3 Nov" for short ranges, "Nov '25" for long ones (never "Nov 25", which reads as a day). */
export const tickFormat = (span: number) => (t: number) => {
  const d = new Date(t);
  if (span <= 300 * 86400000) return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return `${d.toLocaleDateString("en-GB", { month: "short" }).slice(0, 3)} '${String(d.getFullYear()).slice(2)}`;
};

export function ExerciseCharts({ exercise, workouts }: { exercise: Exercise; workouts: Workout[] }) {
  const { unit } = useSettings();
  const metrics = METRICS.filter((m) => m.types.includes(exercise.type));
  const [metric, setMetric] = useState<Metric>(metrics[0]?.id ?? "sets");
  const [range, setRange] = useState("1y");
  const [grouping, setGrouping] = useState<Grouping>("workout");
  const days = RANGES.find((r) => r.id === range)!.days;
  const from = days === Infinity ? -Infinity : Date.now() - days * 86400000;
  const points = useMemo(() => exerciseSeries(workouts, exercise, metric, grouping, from), [workouts, exercise, metric, grouping, from]);
  const trend = useMemo(() => movingAverage(points, 5), [points]);
  const fmt = metricFormatter(metric, unit);
  const u = metricUnit(metric, unit);
  const span = points.length > 1 ? points[points.length - 1].t - points[0].t : 0;
  const label = METRICS.find((m) => m.id === metric)!.label;
  return (
    <div className={s.stack}>
      <div className={s.filters}>
        <select className="select" aria-label="Metric" value={metric} onChange={(e) => setMetric(e.target.value as Metric)}>
          {metrics.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
        <Segmented label="Period" value={range} onChange={setRange} options={RANGES.map((r) => ({ value: r.id, label: r.label }))} />
        <Segmented<Grouping> label="Group by" value={grouping} onChange={setGrouping}
          options={[{ value: "workout", label: "Workout" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }, { value: "year", label: "Year" }]} />
      </div>
      <SectionHeader aside={u}>{label}</SectionHeader>
      <LineChart points={points} trend={grouping === "workout" ? trend : undefined} label={`${label} of ${exercise.name}`}
        formatValue={fmt} formatTime={(t) => formatShortDate(new Date(t).toISOString()) + " " + new Date(t).getFullYear()} formatTick={tickFormat(span)}
        zeroBased={metric === "volume" || metric === "sets" || metric === "reps"} />
      {points.length > 0 && (
        <details>
          <summary className={s.muted}>Show as table</summary>
          <table className={s.table}>
            <thead><tr><th>Date</th><th>{label}{u ? ` (${u})` : ""}</th></tr></thead>
            <tbody>{[...points].reverse().map((p) => <tr key={p.t}><td>{formatShortDate(new Date(p.t).toISOString())} {new Date(p.t).getFullYear()}</td><td>{fmt(p.v)}</td></tr>)}</tbody>
          </table>
        </details>
      )}
    </div>
  );
}

/** Weekly or monthly bars for a whole-program number (used on the statistics page). */
export { BarChart };

export function ExerciseRecords({ exercise, workouts, onOpenWorkout }: { exercise: Exercise; workouts: Workout[]; onOpenWorkout?: (id: string) => void }) {
  const { unit } = useSettings();
  const navigate = useNavigate();
  const open = onOpenWorkout ?? ((id: string) => navigate(`/workout/${id}`));
  const r = useMemo(() => exerciseRecords(workouts, exercise), [workouts, exercise]);
  const tile = (label: string, e: RecordEntry | undefined, value: (e: RecordEntry) => string) => e && (
    <button type="button" className={s.tile} onClick={() => open(e.workout.id)}>
      <div className={s.tileLabel}>{label}</div>
      <div className={s.tileValue}>{value(e)}</div>
      <div className={s.tileSub}>{formatSet(e.set, exercise, unit)} · {formatShortDate(e.workout.startedAt)} {new Date(e.workout.startedAt).getFullYear()}</div>
    </button>
  );
  const any = r.heaviest || r.mostReps || r.longest || r.farthest;
  if (!any) return <EmptyState title="No records yet">Records appear after your first working sets.</EmptyState>;
  return (
    <div className={s.stack}>
      <div className={s.summary}>
        {tile(exercise.type === "assisted_bodyweight" ? "Least assistance" : "Heaviest weight", r.heaviest, (e) => `${formatWeightIn(e.set.weightKg, unit)} ${unit}`)}
        {tile("Best estimated 1RM", r.best1RM, (e) => `${formatNumber(toDisplay(e.value, unit))} ${unit}`)}
        {tile("Most reps", r.mostReps, (e) => `${e.value}`)}
        {tile("Best set volume", r.bestSetVolume, (e) => formatMass(e.value, unit))}
        {tile("Longest", r.longest, (e) => formatDurationS(e.value))}
        {tile("Farthest", r.farthest, (e) => `${distanceToText(e.value)} km`)}
        {r.bestSessionVolume && (
          <button type="button" className={s.tile} onClick={() => open(r.bestSessionVolume!.workout.id)}>
            <div className={s.tileLabel}>Best workout volume</div>
            <div className={s.tileValue}>{formatMass(r.bestSessionVolume.value, unit)}</div>
            <div className={s.tileSub}>{formatShortDate(r.bestSessionVolume.workout.startedAt)} {new Date(r.bestSessionVolume.workout.startedAt).getFullYear()}</div>
          </button>
        )}
      </div>
      {r.byReps.length > 0 && (
        <>
          <SectionHeader>Best weight for each rep count</SectionHeader>
          <table className={s.table}>
            <thead><tr><th>Reps</th><th>Weight</th><th>Date</th></tr></thead>
            <tbody>
              {r.byReps.map(({ reps, entry }) => (
                <tr key={reps} onClick={() => open(entry.workout.id)}>
                  <td>{reps}</td>
                  <td>{exercise.type === "bodyweight_reps" ? "+" : exercise.type === "assisted_bodyweight" ? "−" : ""}{formatWeightIn(entry.set.weightKg, unit)} {unit}</td>
                  <td>{formatShortDate(entry.workout.startedAt)} {new Date(entry.workout.startedAt).getFullYear()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <p className={s.muted}>Warm-up sets and imported values marked for review are left out. Estimated 1RM uses the Epley formula on sets of up to 15 reps.</p>
    </div>
  );
}

/** All three views with a switch, for a sheet or a page. */
export function ExerciseInsights({ exercise, workouts, initial = "history", onOpenWorkout }: {
  exercise: Exercise; workouts: Workout[]; initial?: InsightTab; onOpenWorkout?: (id: string) => void;
}) {
  const [tab, setTab] = useState<InsightTab>(initial);
  return (
    <div className={s.stack}>
      <InsightTabs value={tab} onChange={setTab} />
      {tab === "history" && <ExerciseHistory exercise={exercise} workouts={workouts} onOpenWorkout={onOpenWorkout} />}
      {tab === "charts" && <ExerciseCharts exercise={exercise} workouts={workouts} />}
      {tab === "records" && <ExerciseRecords exercise={exercise} workouts={workouts} onOpenWorkout={onOpenWorkout} />}
    </div>
  );
}
