import { MoreHorizontal, Plus } from "lucide-react";
import type { Exercise, ExerciseBlock, WorkoutSet } from "../../data/types";
import { formatShortDate, formatWeight } from "../../domain/format";
import { Button, IconButton } from "../../ui/controls";
import s from "./workout.module.css";

export type FieldName = "weight" | "reps";
export type Editing = { blockId: string; setId: string; field: FieldName } | { field: "bodyweight" } | null;

type Props = {
  block: ExerciseBlock;
  exercise: Exercise | undefined;
  previous: { startedAt: string; sets: WorkoutSet[] } | null;
  editing: Editing;
  editText: string | null;
  onEditField: (setId: string, field: FieldName) => void;
  onAddSet: () => void;
  onSetMenu: (setId: string) => void;
  onBlockMenu: () => void;
};

const setLabel = (s: WorkoutSet) => `${formatWeight(s.weightKg) || "–"}×${s.reps ?? "–"}`;

export function ExerciseBlockCard({ block, exercise, previous, editing, editText, onEditField, onAddSet, onSetMenu, onBlockMenu }: Props) {
  const isEditing = (setId: string, field: FieldName) =>
    !!editing && "setId" in editing && editing.setId === setId && editing.field === field;
  let workIndex = 0;

  return (
    <article className={s.block} aria-label={exercise?.name}>
      <div className={s.blockHeader}>
        <h2 className={s.blockTitle}>{exercise?.name ?? "Unknown exercise"}</h2>
        <IconButton icon={MoreHorizontal} label={`${exercise?.name ?? "Exercise"} options`} tone="ghost" size="sm" onClick={onBlockMenu} />
      </div>
      <p className={s.blockMeta}>
        {previous ? <>Last time ({formatShortDate(previous.startedAt)}): <span className="num">{previous.sets.map(setLabel).join(", ")}</span></> : "First time"}
      </p>
      {block.note && <p className={s.blockNote}>{block.note}</p>}

      {block.sets.length > 0 && (
        <div className={s.setHead} aria-hidden>
          <span>Set</span><span>{exercise?.isBodyweight ? "+Kg" : "Kg"}</span><span>Reps</span><span>Notes</span><span />
        </div>
      )}
      {block.sets.map((set) => {
        const label = set.type === "warmup" ? "W" : set.type === "drop" ? "D" : String(++workIndex);
        const indexClass = set.type === "warmup" ? s.indexWarmup : set.type === "drop" ? s.indexDrop : "";
        const value = (field: FieldName) => {
          if (isEditing(set.id, field) && editText !== null) return editText;
          return field === "weight" ? formatWeight(set.weightKg) : set.reps === null ? "" : String(set.reps);
        };
        return (
          <div key={set.id} className={s.set}>
            <span className={`${s.index} ${indexClass}`} title={set.type === "normal" ? "Working set" : set.type === "warmup" ? "Warm-up set" : "Drop set"}>{label}</span>
            {(["weight", "reps"] as const).map((field) => {
              const v = value(field);
              return (
                <button key={field} type="button" data-edit={`${set.id}:${field}`} aria-label={`Set ${label} ${field === "weight" ? "weight in kg" : "reps"}`}
                  className={`${s.field} ${v === "" ? s.fieldEmpty : ""} ${isEditing(set.id, field) ? s.fieldEditing : ""} ${set.needsReview ? s.review : ""}`}
                  onClick={() => onEditField(set.id, field)}>
                  {v === "" ? "–" : v}
                </button>
              );
            })}
            <button type="button" className={s.note} onClick={() => onSetMenu(set.id)} aria-label={`Set ${label} notes`}>
              {set.notes ?? (set.rpe ? `RPE ${set.rpe}` : "")}
            </button>
            <IconButton icon={MoreHorizontal} label={`Set ${label} options`} tone="ghost" size="sm" onClick={() => onSetMenu(set.id)} />
          </div>
        );
      })}

      <div className={s.blockFooter}>
        <Button variant="plain" icon={Plus} onClick={onAddSet}>Add Set</Button>
      </div>
    </article>
  );
}
