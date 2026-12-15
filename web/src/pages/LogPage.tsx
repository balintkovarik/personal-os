import { CalendarDays, ChevronLeft, ChevronRight, Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useExercises, useNow, useRoutines, useWorkouts } from "../app/hooks";
import { deleteWorkouts, loadDemo, putWorkout } from "../data/repo";
import type { Exercise, Workout } from "../data/types";
import { dayOfMonth, durationMinutes, formatClock, formatDuration, groupByMonth, weekdayShort, workoutSummary } from "../domain/format";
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
            <IconButton icon={CalendarDays} label="Calendar" onClick={() => setCalendar(true)} />
            <IconButton icon={Plus} label={active ? "Resume workout" : "Start workout"} tone="accent" onClick={onPlus} />
          </>
        } />
      <LargeTitle>Log</LargeTitle>

      {selecting && (
        <div className={s.bulkBar}>
          <Button variant="secondary" size="sm" onClick={() => setSelected(new Set(shown.map((w) => w.id)))}>Select all</Button>
          <Button variant="danger" size="sm" icon={Trash2} disabled={selected.size === 0} onClick={() => setConfirm(true)}>Delete ({selected.size})</Button>
        </div>
      )}

      {workouts && workouts.length === 0 && (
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
      {calendar && workouts && <CalendarSheet workouts={workouts} onClose={() => setCalendar(false)} onOpen={(id) => navigate(`/workout/${id}`)} />}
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

/** Month grid; days with a workout are marked, tapping one lists its workouts. */
function CalendarSheet({ workouts, onOpen, onClose }: { workouts: Workout[]; onOpen: (id: string) => void; onClose: () => void }) {
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [day, setDay] = useState<string | null>(null);
  const byDay = useMemo(() => {
    const m = new Map<string, Workout[]>();
    for (const w of workouts) { const k = dayKey(new Date(w.startedAt)); m.set(k, [...(m.get(k) ?? []), w]); }
    return m;
  }, [workouts]);
  const first = new Date(month);
  first.setDate(1 - ((month.getDay() + 6) % 7));
  const days = Array.from({ length: 42 }, (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
  const today = dayKey(new Date());
  const inMonth = workouts.filter((w) => { const d = new Date(w.startedAt); return d.getFullYear() === month.getFullYear() && d.getMonth() === month.getMonth(); }).length;
  const shift = (n: number) => { setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1)); setDay(null); };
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
          const has = byDay.has(k);
          const cls = [s.calDay, d.getMonth() !== month.getMonth() && s.calOutside, has && s.calHas, k === today && s.calToday, k === day && s.calSelected].filter(Boolean).join(" ");
          return (
            <button key={k} type="button" className={cls} disabled={!has} onClick={() => setDay(k)}
              aria-label={`${d.toLocaleDateString("en-GB", { day: "numeric", month: "long" })}${has ? `, ${byDay.get(k)!.length} workout` : ""}`}>
              {d.getDate()}
            </button>
          );
        })}
      </div>
      <p className={s.calSummary}>{inMonth} {inMonth === 1 ? "workout" : "workouts"} this month</p>
      {day && byDay.get(day) && (
        <List>
          {byDay.get(day)!.map((w) => <ListRow key={w.id} label={w.name} sub={formatDuration(durationMinutes(w))} chevron onClick={() => onOpen(w.id)} />)}
        </List>
      )}
    </Sheet>
  );
}
