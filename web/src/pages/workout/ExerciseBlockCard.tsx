import { BarChart3, MoreHorizontal, NotebookText, Plus, Star } from "lucide-react";
import type { Exercise, ExerciseBlock, ExerciseType, WeightUnit, WorkoutSet } from "../../data/types";
import { formatSetShort, formatShortDate } from "../../domain/format";
import { distanceToText, durationToText, formatDurationS, formatWeightIn } from "../../domain/units";
import { Button, IconButton } from "../../ui/controls";
import s from "./workout.module.css";

export type FieldName = "weight" | "reps" | "duration" | "distance";
export type Editing = { blockId: string; setId: string; field: FieldName } | { field: "bodyweight" } | null;

/** Which inputs a set of this exercise type has, in order. */
export function fieldsFor(type: ExerciseType | undefined): FieldName[] {
  switch (type) {
    case "reps_only": return ["reps"];
    case "duration": return ["duration"];
    case "distance_duration": return ["distance", "duration"];
    default: return ["weight", "reps"];
  }
}

export function fieldLabel(field: FieldName, type: ExerciseType | undefined, unit: WeightUnit): string {
  if (field === "weight") return type === "bodyweight_reps" ? `+${unit}` : type === "assisted_bodyweight" ? `−${unit}` : unit === "kg" ? "Kg" : "Lb";
  if (field === "reps") return "Reps";
  if (field === "duration") return "Min";
  return "Km";
}

/** Text shown in a field when it is not being edited. */
export function fieldText(set: WorkoutSet, field: FieldName, unit: WeightUnit, editing: boolean): string {
  switch (field) {
    case "weight": return formatWeightIn(set.weightKg, unit);
    case "reps": return set.reps === null ? "" : String(set.reps);
    case "duration": return editing ? durationToText(set.durationS) : formatDurationS(set.durationS);
    case "distance": return distanceToText(set.distanceM);
  }
}

type Props = {
  block: ExerciseBlock;
  exercise: Exercise | undefined;
  unit: WeightUnit;
  previous: { startedAt: string; sets: WorkoutSet[] } | null;
  prSets: Set<string>;
  editing: Editing;
  editText: string | null;
  onEditField: (setId: string, field: FieldName) => void;
  onAddSet: () => void;
  onSetMenu: (setId: string) => void;
  onBlockMenu: () => void;
  onInsight: (tab: "history" | "charts" | "records") => void;
};

const SET_MARK: Record<string, string> = { warmup: "W", drop: "D", failure: "F" };

export function ExerciseBlockCard({ block, exercise, unit, previous, prSets, editing, editText, onEditField, onAddSet, onSetMenu, onBlockMenu, onInsight }: Props) {
  const fields = fieldsFor(exercise?.type);
  const isEditing = (setId: string, field: FieldName) =>
    !!editing && "setId" in editing && editing.setId === setId && editing.field === field;
  let workIndex = 0;
  const gridClass = fields.length === 1 ? s.set1 : s.set2;

  return (
    <article className={s.block} aria-label={exercise?.name}>
      <div className={s.blockHeader}>
        <h2 className={s.blockTitle}>{exercise?.name ?? "Unknown exercise"}</h2>
        <IconButton icon={MoreHorizontal} label={`${exercise?.name ?? "Exercise"} options`} tone="ghost" size="sm" onClick={onBlockMenu} />
      </div>
      <p className={s.blockMeta}>
        {previous ? <>Last time ({formatShortDate(previous.startedAt)}): <span className="num">{previous.sets.map((x) => formatSetShort(x, exercise, unit)).join(", ")}</span></> : "First time"}
      </p>
      {exercise?.notes && <p className={s.blockMeta}>{exercise.notes}</p>}
      {block.note && <p className={s.blockNote}>{block.note}</p>}

      {block.sets.length > 0 && (
        <div className={`${s.setHead} ${gridClass}`} aria-hidden>
          <span>Set</span>{fields.map((f) => <span key={f}>{fieldLabel(f, exercise?.type, unit)}</span>)}<span>Notes</span><span />
        </div>
      )}
      {block.sets.map((set) => {
        const label = SET_MARK[set.type] ?? String(++workIndex);
        const indexClass = set.type === "warmup" ? s.indexWarmup : set.type === "drop" ? s.indexDrop : set.type === "failure" ? s.indexFailure : "";
        return (
          <div key={set.id} className={`${s.set} ${gridClass}`}>
            <span className={`${s.index} ${indexClass}`} title={{ normal: "Working set", warmup: "Warm-up set", drop: "Drop set", failure: "Set to failure" }[set.type]}>{label}</span>
            {fields.map((field) => {
              const ed = isEditing(set.id, field);
              const v = ed && editText !== null ? editText : fieldText(set, field, unit, false);
              return (
                <button key={field} type="button" data-edit={`${set.id}:${field}`} aria-label={`Set ${label} ${field === "weight" ? `weight in ${unit}` : field === "duration" ? "time in minutes" : field === "distance" ? "distance in km" : "reps"}${set.prefilled ? ", from last time, not entered yet" : ""}`}
                  className={`${s.field} ${v === "" ? s.fieldEmpty : ""} ${ed ? s.fieldEditing : ""} ${set.prefilled ? s.fieldPrefilled : ""} ${set.needsReview ? s.review : ""}`}
                  onClick={() => onEditField(set.id, field)}>
                  {v === "" ? "–" : v}
                </button>
              );
            })}
            <button type="button" className={s.note} onClick={() => onSetMenu(set.id)} aria-label={`Set ${label} notes`}>
              {prSets.has(set.id) && <span className={s.pr} title="Personal record"><Star size={12} aria-label="Personal record" /> PR </span>}
              {set.rpe ? `RPE ${set.rpe} ` : ""}{set.notes ?? ""}
            </button>
            <IconButton icon={MoreHorizontal} label={`Set ${label} options`} tone="ghost" size="sm" onClick={() => onSetMenu(set.id)} />
          </div>
        );
      })}

      <div className={s.blockFooter}>
        <Button variant="plain" icon={Plus} onClick={onAddSet}>Add Set</Button>
        <span className={s.footerIcons}>
          <IconButton icon={NotebookText} label={`${exercise?.name ?? "Exercise"} history`} tone="ghost" size="sm" onClick={() => onInsight("history")} />
          <IconButton icon={BarChart3} label={`${exercise?.name ?? "Exercise"} charts`} tone="ghost" size="sm" onClick={() => onInsight("charts")} />
          <IconButton icon={Star} label={`${exercise?.name ?? "Exercise"} personal records`} tone="ghost" size="sm" onClick={() => onInsight("records")} />
        </span>
      </div>
    </article>
  );
}
