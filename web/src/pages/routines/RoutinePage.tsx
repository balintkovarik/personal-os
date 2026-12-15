import { useLiveQuery } from "dexie-react-hooks";
import { ArrowUpDown, ChevronLeft, Copy, MoreHorizontal, Play, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useExercises, useWorkouts } from "../../app/hooks";
import { db } from "../../data/db";
import { activeWorkout, deleteRoutine, nextRoutinePosition, putRoutine, putWorkout, updateRoutine } from "../../data/repo";
import { newId } from "../../data/ids";
import type { Routine, RoutineExercise, TargetMode } from "../../data/types";
import { duplicateRoutine, groupBlocks, routineExercise, startRoutine } from "../../domain/workout";
import { Button, IconButton, LiveInput, Segmented, Stepper, TextArea } from "../../ui/controls";
import { EmptyState, LargeTitle, List, ListRow, Page, SectionHeader, TopBar } from "../../ui/layout";
import { ConfirmDialog, Menu, Sheet } from "../../ui/overlays";
import { ExercisePicker } from "../workout/ExercisePicker";
import { ReorderSheet } from "../workout/sheets";
import s from "./routines.module.css";

type Overlay = { kind: "menu" } | { kind: "picker"; replace?: string } | { kind: "item"; id: string } | { kind: "notes" } | { kind: "targets" }
  | { kind: "reorder" } | { kind: "delete" } | { kind: "busy" } | null;

const setsLabel = (x: RoutineExercise) =>
  `${x.warmupSets ? `${x.warmupSets} warm-up${x.warmupSets > 1 ? "s" : ""} + ` : ""}${x.sets} ${x.sets === 1 ? "Set" : "Sets"}`;

export function RoutinePage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const routine = useLiveQuery(() => db.routines.get(id), [id]);
  const exercises = useExercises();
  const workouts = useWorkouts() ?? [];
  const [overlay, setOverlay] = useState<Overlay>(null);

  const back = <IconButton icon={ChevronLeft} label="Back" onClick={() => navigate("/routines")} />;
  if (routine === undefined) return <Page tabs={false}><TopBar start={back} /></Page>;
  if (!routine) return <Page tabs={false}><TopBar start={back} /><EmptyState title="Routine not found" /></Page>;
  const r = routine;
  const update = (fn: (r: Routine) => Routine) => updateRoutine(r.id, fn);
  const name = (exId: string) => exercises.get(exId)?.name ?? "Unknown exercise";

  async function start() {
    const running = await activeWorkout();
    if (running) return setOverlay({ kind: "busy" });
    const w = startRoutine(r, workouts);
    await putWorkout(w);
    navigate(`/workout/${w.id}`);
  }

  function addExercises(ids: string[], superset: boolean) {
    const sid = superset ? newId() : undefined;
    update((x) => ({ ...x, exercises: [...x.exercises, ...ids.map((e) => routineExercise(e, 3, sid))] }));
  }

  const item = overlay?.kind === "item" ? r.exercises.find((x) => x.id === overlay.id) : undefined;
  const itemIndex = item ? r.exercises.indexOf(item) : -1;
  const lastRun = workouts.find((w) => w.routineId === r.id);

  return (
    <Page tabs={false}>
      <TopBar start={back} end={<IconButton icon={MoreHorizontal} label="Routine options" onClick={() => setOverlay({ kind: "menu" })} />} />
      <LargeTitle>{r.name}</LargeTitle>
      <Button block icon={Play} className={s.startButton} onClick={start} disabled={r.exercises.length === 0}>Start this Workout</Button>

      <List>
        <ListRow label={<LiveInput className={s.nameInput} aria-label="Routine name" value={r.name} placeholder="Name"
          onCommit={(name) => update((x) => ({ ...x, name }))} />} />
        <ListRow label="Weight and Reps" value={r.targetMode === "routine" ? "By Routine" : "Latest"} chevron onClick={() => setOverlay({ kind: "targets" })} />
        <ListRow label="Notes" value={r.notes ? r.notes.slice(0, 24) + (r.notes.length > 24 ? "…" : "") : ""} chevron onClick={() => setOverlay({ kind: "notes" })} />
      </List>
      {lastRun && <SectionHeader>Last done {new Date(lastRun.startedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</SectionHeader>}

      <SectionHeader aside={`${r.exercises.length}`}>Exercises</SectionHeader>
      {groupBlocks(r.exercises).map((group) => (
        <div key={group[0].id} className={group.length > 1 ? s.superset : undefined}>
          {group.length > 1 && <SectionHeader><span className={s.supersetLabel}>Superset</span></SectionHeader>}
          <List>
            {group.map((x) => <ListRow key={x.id} label={name(x.exerciseId)} sub={setsLabel(x) + (x.note ? ` · ${x.note}` : "")} chevron onClick={() => setOverlay({ kind: "item", id: x.id })} />)}
          </List>
        </div>
      ))}
      <div className={s.gap} />
      <Button variant="tinted" block icon={Plus} onClick={() => setOverlay({ kind: "picker" })}>Add Exercise</Button>

      {overlay?.kind === "menu" && (
        <Menu onClose={() => setOverlay(null)} items={[
          { label: "Reorder exercises", icon: ArrowUpDown, onSelect: () => setOverlay({ kind: "reorder" }) },
          { label: "Duplicate", icon: Copy, onSelect: async () => { const c = duplicateRoutine(r, await nextRoutinePosition()); await putRoutine(c); navigate(`/routine/${c.id}`); } },
          "divider",
          { label: "Delete routine", icon: Trash2, danger: true, onSelect: () => setOverlay({ kind: "delete" }) },
        ]} />
      )}
      {overlay?.kind === "delete" && (
        <ConfirmDialog message="Delete this routine? Workouts already logged from it are kept." confirmLabel="Delete"
          onCancel={() => setOverlay(null)} onConfirm={async () => { await deleteRoutine(r.id); navigate("/routines", { replace: true }); }} />
      )}
      {overlay?.kind === "busy" && (
        <ConfirmDialog message="A workout is already in progress. Finish it before starting another." confirmLabel="Open it"
          onCancel={() => setOverlay(null)} onConfirm={async () => { const w = await activeWorkout(); if (w) navigate(`/workout/${w.id}`); }} />
      )}
      {overlay?.kind === "targets" && (
        <Sheet title="Weight and Reps" onClose={() => setOverlay(null)}>
          <Segmented<TargetMode> label="Targets" value={r.targetMode} onChange={(v) => update((x) => ({ ...x, targetMode: v }))}
            options={[{ value: "latest", label: "Latest" }, { value: "routine", label: "By Routine" }]} />
          <p>{r.targetMode === "latest"
            ? "Weights and reps are prefilled from the last time you did each exercise, in any workout."
            : "Weights and reps are prefilled from the last time you did this routine, so a heavy day follows the last heavy day."}</p>
        </Sheet>
      )}
      {overlay?.kind === "notes" && (
        <RoutineNotes value={r.notes ?? ""} onClose={() => setOverlay(null)} onSave={(v) => update((x) => ({ ...x, notes: v.trim() || undefined }))} />
      )}
      {overlay?.kind === "reorder" && (
        <ReorderSheet items={r.exercises.map((x) => ({ id: x.id, name: name(x.exerciseId) }))} onClose={() => setOverlay(null)}
          onMove={(itemId, d) => update((x) => {
            const list = [...x.exercises];
            const i = list.findIndex((e) => e.id === itemId);
            const j = i + d;
            if (i < 0 || j < 0 || j >= list.length) return x;
            [list[i], list[j]] = [list[j], list[i]];
            return { ...x, exercises: list };
          })} />
      )}
      {overlay?.kind === "picker" && (
        <ExercisePicker title={overlay.replace ? "Replace exercise" : "Add exercise"} exercises={exercises} workouts={workouts} single={!!overlay.replace}
          onClose={() => setOverlay(null)}
          onPick={(ids, superset) => {
            if (overlay.replace) update((x) => ({ ...x, exercises: x.exercises.map((e) => (e.id === overlay.replace ? { ...e, exerciseId: ids[0] } : e)) }));
            else addExercises(ids, superset);
            setOverlay(null);
          }} />
      )}
      {item && (
        <RoutineItemSheet item={item} name={name(item.exerciseId)} canUp={itemIndex > 0} canDown={itemIndex < r.exercises.length - 1}
          inSuperset={!!item.supersetId} canLink={itemIndex < r.exercises.length - 1}
          onChange={(patch) => update((x) => ({ ...x, exercises: x.exercises.map((e) => (e.id === item.id ? { ...e, ...patch } : e)) }))}
          onMove={(d) => update((x) => {
            const list = [...x.exercises];
            const j = itemIndex + d;
            [list[itemIndex], list[j]] = [list[j], list[itemIndex]];
            return { ...x, exercises: list };
          })}
          onLink={() => update((x) => {
            const next = x.exercises[itemIndex + 1];
            const sid = item.supersetId ?? next.supersetId ?? newId();
            const old = next.supersetId;
            return { ...x, exercises: x.exercises.map((e, i) => (i === itemIndex || i === itemIndex + 1 || (old && e.supersetId === old) ? { ...e, supersetId: sid } : e)) };
          })}
          onUnlink={() => update((x) => {
            const sid = item.supersetId;
            let list = x.exercises.map((e) => (e.id === item.id ? { ...e, supersetId: undefined } : e));
            if (list.filter((e) => e.supersetId === sid).length < 2) list = list.map((e) => (e.supersetId === sid ? { ...e, supersetId: undefined } : e));
            return { ...x, exercises: list };
          })}
          onReplace={() => setOverlay({ kind: "picker", replace: item.id })}
          onDelete={() => { update((x) => ({ ...x, exercises: x.exercises.filter((e) => e.id !== item.id) })); setOverlay(null); }}
          onClose={() => setOverlay(null)} />
      )}
    </Page>
  );
}

function RoutineNotes({ value, onSave, onClose }: { value: string; onSave: (v: string) => void; onClose: () => void }) {
  const [v, setV] = useState(value);
  return (
    <Sheet title="Routine notes" onClose={() => { onSave(v); onClose(); }}>
      <TextArea rows={5} value={v} autoFocus placeholder="Plan, cues, progression…" onChange={(e) => setV(e.target.value)} />
    </Sheet>
  );
}

function RoutineItemSheet({ item, name, canUp, canDown, inSuperset, canLink, onChange, onMove, onLink, onUnlink, onReplace, onDelete, onClose }: {
  item: RoutineExercise; name: string; canUp: boolean; canDown: boolean; inSuperset: boolean; canLink: boolean;
  onChange: (p: Partial<RoutineExercise>) => void; onMove: (d: -1 | 1) => void; onLink: () => void; onUnlink: () => void;
  onReplace: () => void; onDelete: () => void; onClose: () => void;
}) {
  const [note, setNote] = useState(item.note ?? "");
  const close = () => { if (note !== (item.note ?? "")) onChange({ note: note.trim() || undefined }); onClose(); };
  return (
    <Sheet title={name} onClose={close}>
      <div className={s.stepRow}><span>Warm-up sets</span><Stepper label="Warm-up sets" value={item.warmupSets} max={10} onChange={(v) => onChange({ warmupSets: v })} /></div>
      <div className={s.stepRow}><span>Sets</span><Stepper label="Sets" value={item.sets} min={1} max={20} onChange={(v) => onChange({ sets: v })} /></div>
      <TextArea rows={2} placeholder="Add note" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note" />
      <div className={s.actions}>
        <Button variant="secondary" disabled={!canUp} onClick={() => onMove(-1)}>Up</Button>
        <Button variant="secondary" disabled={!canDown} onClick={() => onMove(1)}>Down</Button>
        <Button variant="secondary" onClick={() => { close(); onReplace(); }}>Replace</Button>
      </div>
      {inSuperset
        ? <Button variant="secondary" block onClick={onUnlink}>Remove from superset</Button>
        : <Button variant="secondary" block disabled={!canLink} onClick={onLink}>Create superset with next</Button>}
      <Button variant="danger" block icon={Trash2} onClick={onDelete}>Delete</Button>
    </Sheet>
  );
}
