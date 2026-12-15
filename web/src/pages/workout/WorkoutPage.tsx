import { useLiveQuery } from "dexie-react-hooks";
import { ArrowUpDown, ChevronDown, ChevronLeft, MoreHorizontal, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useExercises, useWorkouts } from "../../app/hooks";
import { db } from "../../data/db";
import { deleteWorkout, putWorkout, updateWorkout } from "../../data/repo";
import type { Workout } from "../../data/types";
import { formatDateTime, formatShortDate, formatWeight } from "../../domain/format";
import { applyKey, parseValue, type Key } from "../../domain/keypad";
import * as ops from "../../domain/workout";
import { Button, IconButton } from "../../ui/controls";
import { Keypad } from "../../ui/Keypad";
import { Card, EmptyState, List, ListRow, Page, TopBar } from "../../ui/layout";
import { ConfirmDialog, Menu } from "../../ui/overlays";
import { ExerciseBlockCard, type Editing, type FieldName } from "./ExerciseBlockCard";
import { ExercisePicker } from "./ExercisePicker";
import { ExerciseSheet, NotesSheet, ReorderSheet, RestTimerButton, SetSheet, TimeSheet } from "./sheets";
import s from "./workout.module.css";

type Overlay =
  | { kind: "menu" } | { kind: "reorder" } | { kind: "confirmDelete" } | { kind: "notes" }
  | { kind: "time"; which: "startedAt" | "endedAt" }
  | { kind: "picker"; replaceBlockId?: string }
  | { kind: "set"; blockId: string; setId: string }
  | { kind: "block"; blockId: string }
  | null;

type Target = { blockId: string; setId: string; field: FieldName } | { field: "bodyweight" };

export function WorkoutPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const workout = useLiveQuery(() => db.workouts.get(id), [id]);
  const workouts = useWorkouts() ?? [];
  const exercises = useExercises();
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [editText, setEditText] = useState<string | null>(null);
  const [replaceNext, setReplaceNext] = useState(true);

  const previous = useMemo(() => {
    const map = new Map<string, { startedAt: string; sets: Workout["blocks"][number]["sets"] } | null>();
    if (!workout) return map;
    for (const b of workout.blocks) {
      if (map.has(b.exerciseId)) continue;
      const p = ops.previousPerformance(workouts, b.exerciseId, workout.startedAt);
      map.set(b.exerciseId, p && { startedAt: p.workout.startedAt, sets: p.sets });
    }
    return map;
  }, [workout, workouts]);

  // Keep the field being edited visible above the keypad.
  useEffect(() => {
    if (editing && "setId" in editing) {
      document.querySelector(`[data-edit="${editing.setId}:${editing.field}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [editing]);

  if (workout === undefined) return <Page tabs={false}><TopBar /></Page>;
  if (workout === null || !workout) {
    return (
      <Page tabs={false}>
        <TopBar start={<IconButton icon={ChevronLeft} label="Back" onClick={() => navigate("/")} />} />
        <EmptyState title="Workout not found" />
      </Page>
    );
  }

  const w = workout;
  const active = !w.endedAt;
  const update = (fn: (w: Workout) => Workout) => updateWorkout(w.id, fn);

  // --- Keypad editing -------------------------------------------------------
  const targets: Target[] = [
    ...w.blocks.flatMap((b) => b.sets.flatMap((st) => (["weight", "reps"] as const).map((field) => ({ blockId: b.id, setId: st.id, field })))),
  ];
  const currentText = (t: Target): string => {
    if (t.field === "bodyweight") return formatWeight(w.bodyweightKg);
    const st = w.blocks.find((b) => b.id === t.blockId)?.sets.find((x) => x.id === t.setId);
    if (!st) return "";
    return t.field === "weight" ? formatWeight(st.weightKg) : st.reps === null ? "" : String(st.reps);
  };
  const begin = (t: Target) => { setEditing(t); setEditText(currentText(t)); setReplaceNext(true); };
  const commit = (t: Target, text: string) => {
    const value = parseValue(text);
    if (t.field === "bodyweight") return update((x) => ({ ...x, bodyweightKg: value, updatedAt: new Date().toISOString() }));
    return update((x) => ops.updateSet(x, t.blockId, t.setId, t.field === "weight" ? { weightKg: value, needsReview: false } : { reps: value === null ? null : Math.round(value), needsReview: false }));
  };
  const index = editing && "setId" in editing ? targets.findIndex((t) => "setId" in t && t.setId === editing.setId && t.field === editing.field) : -1;
  const allowDecimal = editing?.field !== "reps";

  function onKey(k: Key) {
    if (!editing) return;
    const next = applyKey(editText ?? "", k, replaceNext, allowDecimal);
    setEditText(next);
    setReplaceNext(false);
    commit(editing, next);
  }
  function onStep(delta: number) {
    if (!editing) return;
    const next = formatWeight(Math.max(0, (parseValue(editText ?? "") ?? 0) + delta));
    setEditText(next);
    setReplaceNext(true);
    commit(editing, next);
  }
  const done = () => { setEditing(null); setEditText(null); };

  // --- Actions --------------------------------------------------------------
  function addExercise(exerciseId: string) {
    update((x) => {
      const withBlock = ops.addBlock(x, exerciseId);
      const block = withBlock.blocks.at(-1)!;
      const prev = ops.previousPerformance(workouts, exerciseId, x.startedAt);
      return ops.addSet(withBlock, block.id, ops.nextSetValues(block, prev?.sets));
    });
  }
  async function finish() {
    done();
    await update((x) => ops.finishWorkout(x));
    navigate("/");
  }
  async function repeat() {
    const copy = ops.repeatWorkout(w);
    await putWorkout(copy);
    navigate(`/workout/${copy.id}`);
  }

  const openSet = overlay?.kind === "set" ? w.blocks.find((b) => b.id === overlay.blockId)?.sets.find((x) => x.id === overlay.setId) : undefined;
  const openBlockIndex = overlay?.kind === "block" ? w.blocks.findIndex((b) => b.id === overlay.blockId) : -1;
  const openBlock = openBlockIndex >= 0 ? w.blocks[openBlockIndex] : undefined;

  return (
    <Page tabs={false}>
      <TopBar
        start={active ? (
          <>
            <IconButton icon={ChevronDown} label="Minimise" onClick={() => navigate("/")} />
            <Button size="sm" onClick={finish}>Finish</Button>
          </>
        ) : (
          <IconButton icon={ChevronLeft} label="Back" onClick={() => navigate("/")} />
        )}
        title={<span className={s.titleDate}>{formatShortDate(w.startedAt)}</span>}
        end={
          <>
            <RestTimerButton />
            <IconButton icon={MoreHorizontal} label="Workout options" onClick={() => setOverlay({ kind: "menu" })} />
          </>
        }
      />

      <div className={s.stack}>
        <Card>
          <input className={s.nameInput} value={w.name} placeholder="Name" aria-label="Workout name"
            onChange={(e) => update((x) => ({ ...x, name: e.target.value }))} />
          <div className={s.meta}>
            <List>
              <ListRow label="Start" value={formatDateTime(w.startedAt)} onClick={() => setOverlay({ kind: "time", which: "startedAt" })} />
              <ListRow label="End" value={formatDateTime(w.endedAt)} onClick={() => setOverlay({ kind: "time", which: "endedAt" })} />
              <ListRow label="Bodyweight (kg)" value={editing?.field === "bodyweight" ? editText || "–" : formatWeight(w.bodyweightKg) || "–"}
                onClick={() => begin({ field: "bodyweight" })} />
              <ListRow label="Notes" value={w.notes ? w.notes.slice(0, 24) + (w.notes.length > 24 ? "…" : "") : ""} chevron onClick={() => setOverlay({ kind: "notes" })} />
            </List>
          </div>
        </Card>

        {w.blocks.map((b) => (
          <ExerciseBlockCard
            key={b.id}
            block={b}
            exercise={exercises.get(b.exerciseId)}
            previous={previous.get(b.exerciseId) ?? null}
            editing={editing}
            editText={editText}
            onEditField={(setId, field) => begin({ blockId: b.id, setId, field })}
            onAddSet={() => update((x) => ops.addSet(x, b.id, ops.nextSetValues(b, previous.get(b.exerciseId)?.sets)))}
            onSetMenu={(setId) => { done(); setOverlay({ kind: "set", blockId: b.id, setId }); }}
            onBlockMenu={() => { done(); setOverlay({ kind: "block", blockId: b.id }); }}
          />
        ))}

        <Button variant="tinted" block icon={Plus} onClick={() => { done(); setOverlay({ kind: "picker" }); }}>Add Exercise</Button>
        {editing && <div className={s.keypadSpacer} />}
      </div>

      {editing && (
        <Keypad
          label={editing.field === "bodyweight" ? "Bodyweight (kg)" : editing.field === "weight" ? "Weight (kg)" : "Reps"}
          allowDecimal={allowDecimal}
          steps={editing.field === "reps" ? [-1, 1] : [-2.5, 2.5]}
          onKey={onKey}
          onStep={onStep}
          onPrev={index > 0 ? () => begin(targets[index - 1]) : undefined}
          onNext={index >= 0 && index < targets.length - 1 ? () => begin(targets[index + 1]) : undefined}
          onDone={done}
        />
      )}

      {overlay?.kind === "menu" && (
        <Menu onClose={() => setOverlay(null)} items={[
          { label: "Reorder exercises", icon: ArrowUpDown, onSelect: () => setOverlay({ kind: "reorder" }) },
          ...(active ? [] : [{ label: "Repeat workout", icon: RotateCcw, onSelect: repeat }]),
          "divider",
          { label: "Delete workout", icon: Trash2, danger: true, onSelect: () => setOverlay({ kind: "confirmDelete" }) },
        ]} />
      )}
      {overlay?.kind === "confirmDelete" && (
        <ConfirmDialog message="Delete this workout? This cannot be undone." confirmLabel="Delete"
          onCancel={() => setOverlay(null)}
          onConfirm={async () => { await deleteWorkout(w.id); navigate("/"); }} />
      )}
      {overlay?.kind === "reorder" && (
        <ReorderSheet items={w.blocks.map((b) => ({ id: b.id, name: exercises.get(b.exerciseId)?.name ?? "Unknown" }))}
          onMove={(blockId, d) => update((x) => ops.moveBlock(x, blockId, d))} onClose={() => setOverlay(null)} />
      )}
      {overlay?.kind === "notes" && (
        <NotesSheet value={w.notes ?? ""} onClose={() => setOverlay(null)}
          onSave={(v) => update((x) => ({ ...x, notes: v.trim() || undefined }))} />
      )}
      {overlay?.kind === "time" && (
        <TimeSheet title={overlay.which === "startedAt" ? "Start time" : "End time"} value={w[overlay.which]}
          onClose={() => setOverlay(null)}
          onSave={(iso) => update((x) => ({ ...x, [overlay.which]: iso }))} />
      )}
      {overlay?.kind === "picker" && (
        <ExercisePicker title={overlay.replaceBlockId ? "Replace exercise" : "Add exercise"} exercises={exercises} workouts={workouts}
          onClose={() => setOverlay(null)}
          onPick={(exerciseId) => {
            if (overlay.replaceBlockId) update((x) => ops.replaceExercise(x, overlay.replaceBlockId!, exerciseId));
            else addExercise(exerciseId);
            setOverlay(null);
          }} />
      )}
      {overlay?.kind === "set" && openSet && (
        <SetSheet set={openSet} title="Set" onClose={() => setOverlay(null)}
          onType={(t) => update((x) => ops.setSetType(x, overlay.blockId, overlay.setId, t))}
          onCopy={(n) => update((x) => ops.copySet(x, overlay.blockId, overlay.setId, n))}
          onNotes={(n) => update((x) => ops.updateSet(x, overlay.blockId, overlay.setId, { notes: n.trim() || undefined }))}
          onDelete={() => update((x) => ops.removeSet(x, overlay.blockId, overlay.setId))} />
      )}
      {overlay?.kind === "block" && openBlock && (
        <ExerciseSheet name={exercises.get(openBlock.exerciseId)?.name ?? "Exercise"} note={openBlock.note ?? ""}
          canUp={openBlockIndex > 0} canDown={openBlockIndex < w.blocks.length - 1}
          onMove={(d) => update((x) => ops.moveBlock(x, openBlock.id, d))}
          onReplace={() => setOverlay({ kind: "picker", replaceBlockId: openBlock.id })}
          onDelete={() => update((x) => ops.removeBlock(x, openBlock.id))}
          onNote={(n) => update((x) => ops.setBlockNote(x, openBlock.id, n))}
          onClose={() => setOverlay(null)} />
      )}
    </Page>
  );
}
