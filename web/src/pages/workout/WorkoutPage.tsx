import { useLiveQuery } from "dexie-react-hooks";
import { ArrowUpDown, BookmarkPlus, ChevronDown, ChevronLeft, MoreHorizontal, Plus, RotateCcw, Share2, Target, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useExercises, useWorkouts } from "../../app/hooks";
import { useRestTimer } from "../../app/restTimer";
import { useSettings } from "../../app/settings";
import { db } from "../../data/db";
import { newId } from "../../data/ids";
import { activeWorkout, deleteWorkout, nextRoutinePosition, putRoutine, putWorkout, updateWorkout } from "../../data/repo";
import type { TargetMode, Workout, WorkoutSet } from "../../data/types";
import { formatDateTime, formatSet, formatShortDate } from "../../domain/format";
import { applyKey, parseValue, type Key } from "../../domain/keypad";
import { prSetIds } from "../../domain/stats";
import { fromDisplay, formatWeightIn, textToDistance, textToDuration } from "../../domain/units";
import * as ops from "../../domain/workout";
import { Button, IconButton, LiveInput, Segmented } from "../../ui/controls";
import { Keypad } from "../../ui/Keypad";
import { Card, EmptyState, List, ListRow, Page, TopBar } from "../../ui/layout";
import { ConfirmDialog, Menu, Sheet } from "../../ui/overlays";
import { ExerciseInsights, type InsightTab } from "../exercise/Insights";
import { ExerciseBlockCard, fieldsFor, fieldText, type Editing, type FieldName } from "./ExerciseBlockCard";
import { ExercisePicker } from "./ExercisePicker";
import { ExerciseSheet, NotesSheet, ReorderSheet, RestTimerButton, SetSheet, TimeSheet } from "./sheets";
import s from "./workout.module.css";

type Overlay =
  | { kind: "menu" } | { kind: "reorder" } | { kind: "confirmDelete" } | { kind: "notes" } | { kind: "repeat" } | { kind: "targets" }
  | { kind: "time"; which: "startedAt" | "endedAt" }
  | { kind: "picker"; replaceBlockId?: string }
  | { kind: "set"; blockId: string; setId: string }
  | { kind: "block"; blockId: string }
  | { kind: "insight"; exerciseId: string; tab: InsightTab }
  | { kind: "message"; text: string }
  | null;

type Target = { blockId: string; setId: string; field: FieldName } | { field: "bodyweight" };

export function WorkoutPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const workout = useLiveQuery(() => db.workouts.get(id), [id]);
  const workouts = useWorkouts() ?? [];
  const exercises = useExercises();
  const settings = useSettings();
  const timer = useRestTimer();
  const { unit } = settings;
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [editText, setEditText] = useState<string | null>(null);
  const [replaceNext, setReplaceNext] = useState(true);

  const previous = useMemo(() => {
    const map = new Map<string, { startedAt: string; sets: WorkoutSet[] } | null>();
    if (!workout) return map;
    for (const b of workout.blocks) {
      if (map.has(b.exerciseId)) continue;
      const p = ops.previousPerformance(workouts, b.exerciseId, workout.startedAt);
      map.set(b.exerciseId, p && { startedAt: p.workout.startedAt, sets: p.sets });
    }
    return map;
  }, [workout, workouts]);

  const prs = useMemo(() => {
    const ids = new Set<string>();
    if (!workout) return ids;
    for (const exId of new Set(workout.blocks.map((b) => b.exerciseId))) {
      const ex = exercises.get(exId);
      if (ex) for (const x of prSetIds(workouts, workout, ex)) ids.add(x);
    }
    return ids;
  }, [workout, workouts, exercises]);

  // Keep the field being edited visible above the keypad.
  useEffect(() => {
    if (editing && "setId" in editing) {
      document.querySelector(`[data-edit="${editing.setId}:${editing.field}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [editing]);

  if (workout === undefined) return <Page tabs={false}><TopBar /></Page>;
  if (!workout) {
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
  const exType = (blockId: string) => exercises.get(w.blocks.find((b) => b.id === blockId)?.exerciseId ?? "")?.type;

  // --- Keypad editing -------------------------------------------------------
  const targets: Target[] = w.blocks.flatMap((b) =>
    b.sets.flatMap((st) => fieldsFor(exercises.get(b.exerciseId)?.type).map((field) => ({ blockId: b.id, setId: st.id, field }))));
  const currentText = (t: Target): string => {
    if (t.field === "bodyweight") return formatWeightIn(w.bodyweightKg, unit);
    const st = w.blocks.find((b) => b.id === t.blockId)?.sets.find((x) => x.id === t.setId);
    return st ? fieldText(st, t.field, unit, true) : "";
  };
  const begin = (t: Target) => { setEditing(t); setEditText(currentText(t)); setReplaceNext(true); };
  const commit = (t: Target, text: string) => {
    const value = parseValue(text);
    if (t.field === "bodyweight") return update((x) => ({ ...x, bodyweightKg: value === null ? null : fromDisplay(value, unit), updatedAt: new Date().toISOString() }));
    const patch: Partial<WorkoutSet> =
      t.field === "weight" ? { weightKg: value === null ? null : fromDisplay(value, unit) }
      : t.field === "reps" ? { reps: value === null ? null : Math.round(value) }
      : t.field === "duration" ? { durationS: textToDuration(value) }
      : { distanceM: textToDistance(value) };
    return update((x) => ops.updateSet(x, t.blockId, t.setId, { ...patch, needsReview: false, prefilled: undefined }));
  };
  const index = editing && "setId" in editing ? targets.findIndex((t) => "setId" in t && t.setId === editing.setId && t.field === editing.field) : -1;
  const allowDecimal = editing?.field !== "reps";

  /** A set is complete when its last field is left with a value: start the rest timer if that is switched on. */
  function maybeRest() {
    if (!settings.autoRest || !editing || !("setId" in editing) || !active) return;
    const fields = fieldsFor(exType(editing.blockId));
    if (editing.field === fields[fields.length - 1] && editText) timer.start(settings.restSeconds);
  }
  function onKey(k: Key) {
    if (!editing) return;
    const next = applyKey(editText ?? "", k, replaceNext, allowDecimal);
    setEditText(next);
    setReplaceNext(false);
    commit(editing, next);
  }
  function onStep(delta: number) {
    if (!editing) return;
    const next = String(Math.round(Math.max(0, (parseValue(editText ?? "") ?? 0) + delta) * 100) / 100);
    setEditText(next);
    setReplaceNext(true);
    commit(editing, next);
  }
  const done = () => { maybeRest(); setEditing(null); setEditText(null); };
  const go = (t: Target) => { maybeRest(); begin(t); };
  const weightStep = unit === "kg" ? settings.weightStepKg : 5;
  const steps = !editing ? undefined
    : editing.field === "reps" ? [-1, 1]
    : editing.field === "weight" ? [-weightStep, weightStep]
    : [-0.5, 0.5];
  const keypadLabel = !editing ? "" : editing.field === "bodyweight" ? `Bodyweight (${unit})` : editing.field === "weight" ? `Weight (${unit})`
    : editing.field === "reps" ? "Reps" : editing.field === "duration" ? "Time (minutes)" : "Distance (km)";

  // --- Actions --------------------------------------------------------------
  function addExercises(ids: string[], superset: boolean) {
    const sid = superset ? newId() : undefined;
    update((x) => {
      let out = x;
      for (const exerciseId of ids) {
        out = ops.addBlock(out, exerciseId, sid);
        const block = out.blocks.at(-1)!;
        const prev = ops.previousPerformance(workouts, exerciseId, x.startedAt);
        out = ops.addSet(out, block.id, ops.nextSetValues(block, prev?.sets), "normal", true);
      }
      return out;
    });
  }
  async function finish() {
    done();
    await update((x) => ops.finishWorkout(x));
    navigate("/");
  }
  async function repeat(mode: "exact" | "latest") {
    if (await activeWorkout()) return setOverlay({ kind: "message", text: "A workout is already in progress. Finish it first." });
    const copy = ops.repeatWorkout(w, new Date(), mode, workouts);
    await putWorkout(copy);
    navigate(`/workout/${copy.id}`);
  }
  async function saveAsRoutine() {
    const r = ops.routineFromWorkout(w, await nextRoutinePosition());
    await putRoutine(r);
    navigate(`/routine/${r.id}`);
  }
  async function share() {
    const names = new Map([...exercises.values()].map((e) => [e.id, e.name]));
    const exOfSet = new Map(w.blocks.flatMap((b) => b.sets.map((st) => [st.id, exercises.get(b.exerciseId)] as const)));
    const text = ops.workoutText(w, names, (st) => formatSet(st, exOfSet.get(st.id), unit));
    try {
      if (navigator.share) await navigator.share({ title: w.name, text });
      else {
        await navigator.clipboard.writeText(text);
        setOverlay({ kind: "message", text: "Workout copied to the clipboard." });
      }
    } catch { /* cancelled */ }
  }

  const openSet = overlay?.kind === "set" ? w.blocks.find((b) => b.id === overlay.blockId)?.sets.find((x) => x.id === overlay.setId) : undefined;
  const openBlockIndex = overlay?.kind === "block" ? w.blocks.findIndex((b) => b.id === overlay.blockId) : -1;
  const openBlock = openBlockIndex >= 0 ? w.blocks[openBlockIndex] : undefined;
  const insightEx = overlay?.kind === "insight" ? exercises.get(overlay.exerciseId) : undefined;

  const card = (b: Workout["blocks"][number]) => (
    <ExerciseBlockCard
      key={b.id}
      block={b}
      exercise={exercises.get(b.exerciseId)}
      unit={unit}
      previous={previous.get(b.exerciseId) ?? null}
      prSets={prs}
      editing={editing}
      editText={editText}
      onEditField={(setId, field) => go({ blockId: b.id, setId, field })}
      onAddSet={() => update((x) => ops.addSet(x, b.id, ops.nextSetValues(b, previous.get(b.exerciseId)?.sets), "normal", true))}
      onSetMenu={(setId) => { done(); setOverlay({ kind: "set", blockId: b.id, setId }); }}
      onBlockMenu={() => { done(); setOverlay({ kind: "block", blockId: b.id }); }}
      onInsight={(tab) => { done(); setOverlay({ kind: "insight", exerciseId: b.exerciseId, tab }); }}
    />
  );

  return (
    <Page tabs={false}>
      <TopBar
        start={active ? (
          <>
            <IconButton icon={ChevronDown} label="Minimise" onClick={() => navigate("/")} />
            <Button size="sm" onClick={finish}>Finish</Button>
          </>
        ) : (
          <IconButton icon={ChevronLeft} label="Back" onClick={() => navigate(-1)} />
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
          <LiveInput className={s.nameInput} value={w.name} placeholder="Name" aria-label="Workout name"
            onCommit={(name) => update((x) => ({ ...x, name }))} />
          <div className={s.meta}>
            <List>
              <ListRow label="Start" value={formatDateTime(w.startedAt)} onClick={() => setOverlay({ kind: "time", which: "startedAt" })} />
              <ListRow label="End" value={formatDateTime(w.endedAt)} onClick={() => setOverlay({ kind: "time", which: "endedAt" })} />
              <ListRow label={`Bodyweight (${unit})`} value={editing?.field === "bodyweight" ? editText || "–" : formatWeightIn(w.bodyweightKg, unit) || "–"}
                onClick={() => go({ field: "bodyweight" })} />
              <ListRow label="Notes" value={w.notes ? w.notes.slice(0, 24) + (w.notes.length > 24 ? "…" : "") : ""} chevron onClick={() => setOverlay({ kind: "notes" })} />
            </List>
          </div>
        </Card>

        {ops.groupBlocks(w.blocks).map((group) => group.length > 1 ? (
          <section key={group[0].id} className={s.superset} aria-label="Superset">
            <span className={s.supersetLabel}>Superset</span>
            {group.map(card)}
          </section>
        ) : card(group[0]))}

        <Button variant="tinted" block icon={Plus} onClick={() => { done(); setOverlay({ kind: "picker" }); }}>Add Exercise</Button>
        {editing && <div className={s.keypadSpacer} />}
      </div>

      {editing && (
        <Keypad
          label={keypadLabel}
          allowDecimal={allowDecimal}
          steps={steps}
          onKey={onKey}
          onStep={onStep}
          onPrev={index > 0 ? () => go(targets[index - 1]) : undefined}
          onNext={index >= 0 && index < targets.length - 1 ? () => go(targets[index + 1]) : undefined}
          onDone={done}
        />
      )}

      {overlay?.kind === "menu" && (
        <Menu onClose={() => setOverlay(null)} items={[
          { label: "Reorder exercises", icon: ArrowUpDown, onSelect: () => setOverlay({ kind: "reorder" }) },
          ...(w.routineId ? [{ label: "Weight and rep targets", icon: Target, onSelect: () => setOverlay({ kind: "targets" }) }] : []),
          { label: "Share", icon: Share2, onSelect: share },
          { label: "Repeat workout", icon: RotateCcw, onSelect: () => setOverlay({ kind: "repeat" }) },
          { label: "Save as routine", icon: BookmarkPlus, onSelect: saveAsRoutine },
          "divider",
          { label: "Delete workout", icon: Trash2, danger: true, onSelect: () => setOverlay({ kind: "confirmDelete" }) },
        ]} />
      )}
      {overlay?.kind === "message" && (
        <ConfirmDialog message={overlay.text} confirmLabel="OK" onCancel={() => setOverlay(null)} onConfirm={() => setOverlay(null)} />
      )}
      {overlay?.kind === "repeat" && (
        <Sheet title="Repeat workout" onClose={() => setOverlay(null)}>
          <div className={s.choice}>
            <Button block onClick={() => repeat("latest")}>Use latest weights and reps</Button>
            <Button block variant="secondary" onClick={() => repeat("exact")}>Use this workout's weights and reps</Button>
          </div>
        </Sheet>
      )}
      {overlay?.kind === "targets" && (
        <TargetsSheet onClose={() => setOverlay(null)} onApply={(mode) => { update((x) => ops.applyTargets(x, workouts, mode)); setOverlay(null); }} />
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
        <ExercisePicker title={overlay.replaceBlockId ? "Replace exercise" : "Select exercise"} exercises={exercises} workouts={workouts} single={!!overlay.replaceBlockId}
          onClose={() => setOverlay(null)}
          onPick={(ids, superset) => {
            if (overlay.replaceBlockId) update((x) => ops.replaceExercise(x, overlay.replaceBlockId!, ids[0]));
            else addExercises(ids, superset);
            setOverlay(null);
          }} />
      )}
      {overlay?.kind === "set" && openSet && (
        <SetSheet set={openSet} title="Set" onClose={() => setOverlay(null)}
          onType={(t) => update((x) => ops.updateSet(x, overlay.blockId, overlay.setId, { type: t, prefilled: undefined }))}
          onRpe={(rpe) => update((x) => ops.updateSet(x, overlay.blockId, overlay.setId, { rpe, prefilled: undefined }))}
          onCopy={(n) => update((x) => ops.copySet(x, overlay.blockId, overlay.setId, n))}
          onNotes={(n) => update((x) => ops.updateSet(x, overlay.blockId, overlay.setId, { notes: n.trim() || undefined }))}
          onDelete={() => update((x) => ops.removeSet(x, overlay.blockId, overlay.setId))} />
      )}
      {overlay?.kind === "block" && openBlock && (
        <ExerciseSheet name={exercises.get(openBlock.exerciseId)?.name ?? "Exercise"} note={openBlock.note ?? ""}
          canUp={openBlockIndex > 0} canDown={openBlockIndex < w.blocks.length - 1}
          inSuperset={!!openBlock.supersetId} canLink={openBlockIndex < w.blocks.length - 1}
          onMove={(d) => update((x) => ops.moveBlock(x, openBlock.id, d))}
          onReplace={() => setOverlay({ kind: "picker", replaceBlockId: openBlock.id })}
          onDelete={() => update((x) => ops.removeBlock(x, openBlock.id))}
          onNote={(n) => update((x) => ops.setBlockNote(x, openBlock.id, n))}
          onLink={() => update((x) => ops.linkSuperset(x, openBlock.id))}
          onUnlink={() => update((x) => ops.unlinkSuperset(x, openBlock.id))}
          onDetails={() => navigate(`/exercises/${openBlock.exerciseId}/edit`)}
          onInsight={(tab) => setOverlay({ kind: "insight", exerciseId: openBlock.exerciseId, tab })}
          onClose={() => setOverlay(null)} />
      )}
      {overlay?.kind === "insight" && insightEx && (
        <Sheet title={insightEx.name} onClose={() => setOverlay(null)}>
          <ExerciseInsights exercise={insightEx} workouts={workouts} initial={overlay.tab}
            onOpenWorkout={(wid) => { setOverlay(null); if (wid !== w.id) navigate(`/workout/${wid}`); }} />
        </Sheet>
      )}
    </Page>
  );
}

function TargetsSheet({ onApply, onClose }: { onApply: (m: TargetMode) => void; onClose: () => void }) {
  const [mode, setMode] = useState<TargetMode>("latest");
  return (
    <Sheet title="Weight and rep targets" onClose={onClose}>
      <Segmented<TargetMode> label="Targets" value={mode} onChange={setMode}
        options={[{ value: "latest", label: "Latest" }, { value: "routine", label: "By Routine" }]} />
      <p>Refill this workout's weights and reps from {mode === "latest" ? "the last time you did each exercise" : "the last time you did this routine"}.</p>
      <Button block onClick={() => onApply(mode)}>Apply</Button>
    </Sheet>
  );
}
