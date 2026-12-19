import { CalendarDays, ChevronLeft, ChevronRight, Footprints, Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useExercises, useNow, useRoutines, useRunPlans, useRuns, useWorkouts } from "../app/hooks";
import { useSettings } from "../app/settings";
import { deleteWorkouts, loadDemo, putWorkout } from "../data/repo";
import type { Exercise, Run, RunPlan, Workout } from "../data/types";
import { dayOfMonth, durationMinutes, formatClock, formatDuration, groupByMonth, weekdayShort, workoutSummary } from "../domain/format";
import { describeItem, formatClockS, formatDistance, formatPace, formatPlanDate, localDate, runTime, todayLocal, actualPace } from "../domain/running";
import { createWorkout, startRoutine } from "../domain/workout";
import { Button, IconButton } from "../ui/controls";
import { EmptyState, LargeTitle, List, ListRow, Page, SectionHeader, TopBar } from "../ui/layout";
import { ConfirmDialog, Sheet } from "../ui/overlays";
import { TabBar } from "../ui/TabBar";
import s from "./LogPage.module.css";

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

export function LogPage() {
  const workouts = useWorkouts();
  const exercises = useExercises();
  const routines = useRoutines() ?? [];
  const plans = useRunPlans() ?? [];
  const runs = useRuns() ?? [];
  const settings = useSettings();
  const navigate = useNavigate();
  const active = workouts?.find((w) => !w.endedAt);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const [calendar, setCalendar] = useState(false);
  const [starting, setStarting] = useState(false);
  const [limit, setLimit] = useState(60);

  async function startEmpty() {
    const w = createWorkout();
    await putWorkout(w);
    navigate(`/workout/${w.id}`);
  }
  function onPlus() {
    if (active) return navigate(`/workout/${active.id}`);
    if (routines.length) setStarting(true);
    else startEmpty();
  }
  const toggle = (id: string) => setSelected((old) => {
    const n = new Set(old);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });
  const shown = workouts?.slice(0, limit) ?? [];

  return (
    <Page>
      <TopBar
        start={workouts && workouts.length > 0 && (
          <Button size="sm" variant="secondary" onClick={() => { setSelecting(!selecting); setSelected(new Set()); }}>{selecting ? "Done" : "Edit"}</Button>
        )}
        end={
          <>
            <IconButton icon={Footprints} label="Add run" onClick={() => navigate("/runs/new")} />
            <IconButton icon={CalendarDays} label="Calendar" onClick={() => setCalendar(true)} />
            <IconButton icon={Plus} label={active ? "Resume workout" : "Start workout"} tone="accent" onClick={onPlus} />
          </>
        } />
      <LargeTitle>Log</LargeTitle>

      <RunsBlock plans={plans} runs={runs} tz={settings.timeZone} onOpenPlan={(id) => navigate(`/run-plan/${id}`)} onOpenRun={(id) => navigate(`/run/${id}`)}
        onAddResult={(id) => navigate(`/runs/new?plan=${id}`)} />

      {selecting && (
        <div className={s.bulkBar}>
          <Button variant="secondary" size="sm" onClick={() => setSelected(new Set(shown.map((w) => w.id)))}>Select all</Button>
          <Button variant="danger" size="sm" icon={Trash2} disabled={selected.size === 0} onClick={() => setConfirm(true)}>Delete ({selected.size})</Button>
        </div>
      )}

      {workouts && workouts.length === 0 && runs.length === 0 && (
        <EmptyState
          title="No workouts yet"
          action={
            <>
              <Button icon={Plus} onClick={startEmpty}>Start a workout</Button>
              <Button variant="plain" onClick={() => loadDemo()}>Load demo data</Button>
            </>
          }
        >
          Start logging, or import your history from Profile.
        </EmptyState>
      )}

      {groupByMonth(shown).map((g) => (
        <section key={g.key}>
          <SectionHeader aside={`${g.workouts.length} ${g.workouts.length === 1 ? "workout" : "workouts"}`}>{g.label}</SectionHeader>
          <div className={s.list}>
            {g.workouts.map((w) => (
              <WorkoutCard key={w.id} workout={w} exercises={exercises} selecting={selecting} selected={selected.has(w.id)}
                onOpen={() => (selecting ? toggle(w.id) : navigate(`/workout/${w.id}`))} />
            ))}
          </div>
        </section>
      ))}
      {workouts && workouts.length > limit && (
        <>
          <SectionHeader>{workouts.length - limit} older workouts</SectionHeader>
          <Button variant="secondary" block onClick={() => setLimit(limit + 120)}>Show more</Button>
        </>
      )}

      {confirm && (
        <ConfirmDialog message={`Delete ${selected.size} ${selected.size === 1 ? "workout" : "workouts"}? This cannot be undone.`} confirmLabel="Delete"
          onCancel={() => setConfirm(false)}
          onConfirm={async () => { await deleteWorkouts([...selected]); setSelected(new Set()); setConfirm(false); setSelecting(false); }} />
      )}
      {calendar && workouts && <CalendarSheet workouts={workouts} runs={runs} plans={plans} tz={settings.timeZone} onClose={() => setCalendar(false)} onOpen={(id) => navigate(`/workout/${id}`)}
        onOpenRun={(id) => navigate(`/run/${id}`)} onOpenPlan={(id) => navigate(`/run-plan/${id}`)} />}
      {starting && (
        <Sheet title="Start workout" onClose={() => setStarting(false)}>
          <Button block icon={Plus} onClick={startEmpty}>Empty workout</Button>
          <SectionHeader>From a routine</SectionHeader>
          <List>
            {routines.map((r) => (
              <ListRow key={r.id} label={r.name} sub={`${r.exercises.length} exercises`} chevron onClick={async () => {
                const w = startRoutine(r, workouts ?? []);
                await putWorkout(w);
                navigate(`/workout/${w.id}`);
              }} />
            ))}
          </List>
        </Sheet>
      )}

      <TabBar above={active && <ResumeBar workout={active} onOpen={() => navigate(`/workout/${active.id}`)} />} />
    </Page>
  );
}

/** Today's planned run (with its steps) and the latest runs. Shown only when there is something to show. */
function RunsBlock({ plans, runs, tz, onOpenPlan, onOpenRun, onAddResult }: {
  plans: RunPlan[]; runs: Run[]; tz?: string; onOpenPlan: (id: string) => void; onOpenRun: (id: string) => void; onAddResult: (id: string) => void;
}) {
  const today = todayLocal(tz);
  const done = new Set(runs.filter((r) => r.planId).map((r) => r.planId!));
  const planned = plans.filter((p) => p.date === today && !done.has(p.id));
  const recent = runs.slice(0, 3);
  if (!planned.length && !recent.length) return null;
  return (
    <div aria-label="Runs" role="group">
      {planned.map((p) => (
        <div key={p.id} className={s.runCard} data-testid="today-run">
          <button type="button" className={s.runLink} onClick={() => onOpenPlan(p.id)}>
            <Footprints className={s.runIcon} aria-hidden /> Today: {p.name}
          </button>
          <ul className={s.runSteps}>{p.steps.map((i, n) => <li key={n}>{describeItem(i)}</li>)}</ul>
          <Button variant="tinted" size="sm" className={s.runAction} onClick={() => onAddResult(p.id)}>Add the result</Button>
        </div>
      ))}
      {recent.length > 0 && <SectionHeader aside={`${runs.length}`}>Runs</SectionHeader>}
      {recent.map((r) => <RunCard key={r.id} run={r} plan={plans.find((p) => p.id === r.planId)} tz={tz} onOpen={() => onOpenRun(r.id)} />)}
    </div>
  );
}

function RunCard({ run: r, plan, tz, onOpen }: { run: Run; plan?: RunPlan; tz?: string; onOpen: () => void }) {
  const t = runTime(r), p = actualPace(r);
  return (
    <button type="button" className={s.runCard} onClick={onOpen}>
      <span className={s.runTitle}><Footprints className={s.runIcon} aria-hidden /> {r.name || plan?.name || "Run"}</span>
      <span className={s.runSub}>
        {formatPlanDate(localDate(r.startedAt, tz))} · {formatDistance(r.distanceM)}{t ? ` · ${formatClockS(t)}` : ""}{p ? ` · ${formatPace(p)}/km` : ""}{plan ? "" : " · unplanned"}
      </span>
    </button>
  );
}

function WorkoutCard({ workout: w, exercises, selecting, selected, onOpen }: {
  workout: Workout; exercises: Map<string, Exercise>; selecting: boolean; selected: boolean; onOpen: () => void;
}) {
  const lines = workoutSummary(w, exercises);
  const inProgress = !w.endedAt;
  return (
    <button type="button" className={`${s.card} ${inProgress ? s.active : ""} ${selecting ? s.selectable : ""}`} onClick={onOpen}
      aria-pressed={selecting ? selected : undefined}>
      {selecting && <span className={`${s.check} ${selected ? s.checked : ""}`} aria-hidden />}
      <span className={`${s.badge} ${inProgress ? s.activeBadge : ""}`}>
        <span className={s.badgeWeekday}>{weekdayShort(w.startedAt)}</span>
        <span className={`${s.badgeDay} num`}>{dayOfMonth(w.startedAt)}</span>
      </span>
      <span>
        <span className={s.name}>{w.name}</span>
        <span className={s.lines}>
          {lines.length === 0 && <span>No exercises yet</span>}
          {lines.map((l, i) => (
            <span key={i} className={s.line}><span className="num">{l.count}×</span> {l.name}</span>
          ))}
        </span>
      </span>
      <span className={`${s.duration} ${inProgress ? s.live : ""} num`}>{formatDuration(durationMinutes(w))}</span>
    </button>
  );
}

function ResumeBar({ workout, onOpen }: { workout: Workout; onOpen: () => void }) {
  const now = useNow(1000);
  return (
    <button type="button" className={s.resume} onClick={onOpen}>
      <span>{workout.name}</span>
      <span className="num">{formatClock((now - Date.parse(workout.startedAt)) / 1000)}</span>
    </button>
  );
}

/** Month grid; days with a workout or a run are marked, planned runs have a dashed outline. Tapping a day lists them. */
function CalendarSheet({ workouts, runs, plans, tz, onOpen, onOpenRun, onOpenPlan, onClose }: {
  workouts: Workout[]; runs: Run[]; plans: RunPlan[]; tz?: string; onOpen: (id: string) => void; onOpenRun: (id: string) => void; onOpenPlan: (id: string) => void; onClose: () => void;
}) {
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [day, setDay] = useState<string | null>(null);
  // Runs and planned runs use calendar dates in the app time zone; both are keyed like the grid's days.
  const keyOf = (ymd: string) => { const [y, m, d] = ymd.split("-").map(Number); return `${y}-${m - 1}-${d}`; };
  const done = useMemo(() => new Set(runs.filter((r) => r.planId).map((r) => r.planId!)), [runs]);
  const byDay = useMemo(() => {
    const m = new Map<string, { workouts: Workout[]; runs: Run[]; planned: RunPlan[] }>();
    const at = (k: string) => { if (!m.has(k)) m.set(k, { workouts: [], runs: [], planned: [] }); return m.get(k)!; };
    for (const w of workouts) at(dayKey(new Date(w.startedAt))).workouts.push(w);
    for (const r of runs) at(keyOf(localDate(r.startedAt, tz))).runs.push(r);
    for (const p of plans) if (p.date && !done.has(p.id)) at(keyOf(p.date)).planned.push(p);
    return m;
  }, [workouts, runs, plans, done, tz]);
  const first = new Date(month);
  first.setDate(1 - ((month.getDay() + 6) % 7));
  const days = Array.from({ length: 42 }, (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
  const today = dayKey(new Date());
  const inMonth = (d: Date) => d.getFullYear() === month.getFullYear() && d.getMonth() === month.getMonth();
  const nWorkouts = workouts.filter((w) => inMonth(new Date(w.startedAt))).length;
  const nRuns = runs.filter((r) => { const [y, mo] = localDate(r.startedAt, tz).split("-").map(Number); return y === month.getFullYear() && mo - 1 === month.getMonth(); }).length;
  const shift = (n: number) => { setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1)); setDay(null); };
  const selected = day ? byDay.get(day) : undefined;
  return (
    <Sheet title="Calendar" onClose={onClose}>
      <div className={s.calHead}>
        <IconButton icon={ChevronLeft} label="Previous month" size="sm" onClick={() => shift(-1)} />
        <span className={s.calTitle}>{month.toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</span>
        <IconButton icon={ChevronRight} label="Next month" size="sm" onClick={() => shift(1)} />
      </div>
      <div className={s.calGrid}>
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <span key={d} className={s.calWeekday}>{d}</span>)}
        {days.map((d) => {
          const k = dayKey(d);
          const e = byDay.get(k);
          const has = !!e && (e.workouts.length > 0 || e.runs.length > 0);
          const cls = [s.calDay, d.getMonth() !== month.getMonth() && s.calOutside, has && s.calHas, e && e.planned.length > 0 && s.calPlanned, k === today && s.calToday, k === day && s.calSelected].filter(Boolean).join(" ");
          const parts = [e?.workouts.length ? `${e.workouts.length} workout` : "", e?.runs.length ? `${e.runs.length} run` : "", e?.planned.length ? "planned run" : ""].filter(Boolean).join(", ");
          return (
            <button key={k} type="button" className={cls} disabled={!e} onClick={() => setDay(k)}
              aria-label={`${d.toLocaleDateString("en-GB", { day: "numeric", month: "long" })}${parts ? `, ${parts}` : ""}`}>
              {d.getDate()}
            </button>
          );
        })}
      </div>
      <p className={s.calSummary}>{nWorkouts} {nWorkouts === 1 ? "workout" : "workouts"} this month{nRuns > 0 ? ` · ${nRuns} ${nRuns === 1 ? "run" : "runs"}` : ""}</p>
      {selected && (
        <List>
          {selected.workouts.map((w) => <ListRow key={w.id} label={w.name} sub={formatDuration(durationMinutes(w))} chevron onClick={() => onOpen(w.id)} />)}
          {selected.runs.map((r) => <ListRow key={r.id} icon={Footprints} label={r.name || "Run"} sub={`${formatDistance(r.distanceM)}${runTime(r) ? ` · ${formatClockS(runTime(r)!)}` : ""}`} chevron onClick={() => onOpenRun(r.id)} />)}
          {selected.planned.map((p) => <ListRow key={p.id} icon={Footprints} label={p.name} sub="Planned run" chevron onClick={() => onOpenPlan(p.id)} />)}
        </List>
      )}
    </Sheet>
  );
}
