import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useExercises, useRoutines } from "../../app/hooks";
import { deleteRoutine, nextRoutinePosition, putRoutine, reorderRoutines } from "../../data/repo";
import { createRoutine } from "../../domain/workout";
import { Button, IconButton } from "../../ui/controls";
import { EmptyState, LargeTitle, List, ListRow, Page, TopBar } from "../../ui/layout";
import { ConfirmDialog } from "../../ui/overlays";
import { TabBar } from "../../ui/TabBar";
import s from "./routines.module.css";

export function RoutinesPage() {
  const routines = useRoutines();
  const exercises = useExercises();
  const navigate = useNavigate();
  const [editMode, setEditMode] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);

  async function add() {
    const r = createRoutine("New Routine", await nextRoutinePosition());
    await putRoutine(r);
    navigate(`/routine/${r.id}`);
  }
  const move = (i: number, d: -1 | 1) => {
    const ids = routines!.map((r) => r.id);
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    reorderRoutines(ids);
  };

  return (
    <Page>
      <TopBar start={routines && routines.length > 0 && <Button size="sm" variant="secondary" onClick={() => setEditMode(!editMode)}>{editMode ? "Done" : "Edit"}</Button>}
        end={<IconButton icon={Plus} label="New routine" tone="accent" onClick={add} />} />
      <LargeTitle>Routines</LargeTitle>
      {routines && routines.length === 0 && (
        <EmptyState title="No routines yet" action={<Button icon={Plus} onClick={add}>New routine</Button>}>
          Plan your training days, then start a workout in one tap. You can also save any workout as a routine.
        </EmptyState>
      )}
      {routines && routines.length > 0 && (
        <List>
          {routines.map((r, i) => (
            <ListRow key={r.id} label={r.name}
              sub={r.exercises.map((x) => exercises.get(x.exerciseId)?.name).filter(Boolean).slice(0, 4).join(", ") + (r.exercises.length > 4 ? "…" : "") || "No exercises"}
              chevron={!editMode} onClick={editMode ? undefined : () => navigate(`/routine/${r.id}`)}
              end={editMode && (
                <span className={s.editRow}>
                  <IconButton icon={ArrowUp} label={`Move ${r.name} up`} size="sm" tone="ghost" disabled={i === 0} onClick={() => move(i, -1)} />
                  <IconButton icon={ArrowDown} label={`Move ${r.name} down`} size="sm" tone="ghost" disabled={i === routines.length - 1} onClick={() => move(i, 1)} />
                  <IconButton icon={Trash2} label={`Delete ${r.name}`} size="sm" tone="ghost" onClick={() => setDeleting(r.id)} />
                </span>
              )} />
          ))}
        </List>
      )}
      {deleting && (
        <ConfirmDialog message="Delete this routine? Workouts already logged from it are kept." confirmLabel="Delete"
          onCancel={() => setDeleting(null)} onConfirm={async () => { await deleteRoutine(deleting); setDeleting(null); }} />
      )}
      <TabBar />
    </Page>
  );
}
