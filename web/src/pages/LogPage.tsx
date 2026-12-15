import { Plus } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useExercises, useNow, useWorkouts } from "../app/hooks";
import { importFile, putWorkout } from "../data/repo";
import { demoData } from "../data/demo";
import type { Exercise, Workout } from "../data/types";
import { dayOfMonth, durationMinutes, formatClock, formatDuration, groupByMonth, weekdayShort, workoutSummary } from "../domain/format";
import { createWorkout } from "../domain/workout";
import { Button, IconButton } from "../ui/controls";
import { EmptyState, LargeTitle, Page, SectionHeader, TopBar } from "../ui/layout";
import { TabBar } from "../ui/TabBar";
import s from "./LogPage.module.css";

export function LogPage() {
  const workouts = useWorkouts();
  const exercises = useExercises();
  const navigate = useNavigate();
  const active = workouts?.find((w) => !w.endedAt);

  async function start() {
    if (active) return navigate(`/workout/${active.id}`);
    const w = createWorkout();
    await putWorkout(w);
    navigate(`/workout/${w.id}`);
  }

  return (
    <Page>
      <TopBar end={<IconButton icon={Plus} label={active ? "Resume workout" : "Start workout"} tone="accent" onClick={start} />} />
      <LargeTitle>Log</LargeTitle>

      {workouts && workouts.length === 0 && (
        <EmptyState
          title="No workouts yet"
          action={
            <>
              <Button icon={Plus} onClick={start}>Start a workout</Button>
              <Button variant="plain" onClick={() => importFile(demoData())}>Load demo data</Button>
            </>
          }
        >
          Start logging, or import your history from Profile.
        </EmptyState>
      )}

      {workouts &&
        groupByMonth(workouts).map((g) => (
          <section key={g.key}>
            <SectionHeader aside={`${g.workouts.length} ${g.workouts.length === 1 ? "workout" : "workouts"}`}>{g.label}</SectionHeader>
            <div className={s.list}>
              {g.workouts.map((w) => (
                <WorkoutCard key={w.id} workout={w} exercises={exercises} onOpen={() => navigate(`/workout/${w.id}`)} />
              ))}
            </div>
          </section>
        ))}

      <TabBar above={active && <ResumeBar workout={active} onOpen={() => navigate(`/workout/${active.id}`)} />} />
    </Page>
  );
}

function WorkoutCard({ workout: w, exercises, onOpen }: { workout: Workout; exercises: Map<string, Exercise>; onOpen: () => void }) {
  const lines = workoutSummary(w, exercises);
  const inProgress = !w.endedAt;
  return (
    <button type="button" className={`${s.card} ${inProgress ? s.active : ""}`} onClick={onOpen}>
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
