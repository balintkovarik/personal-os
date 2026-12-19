import { ArrowDown, ArrowUp, Dumbbell, Footprints, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useExercises, useRoutines, useRunPlans } from "../../app/hooks";
import { deleteRoutine, deleteRunPlan, nextRoutinePosition, putRoutine, putRunPlan, reorderRoutines } from "../../data/repo";
import { createPlan, describeItem, formatPlanDate } from "../../domain/running";
import { createRoutine } from "../../domain/workout";
import { Button, IconButton } from "../../ui/controls";
import { EmptyState, LargeTitle, List, ListRow, Page, SectionHeader, TopBar } from "../../ui/layout";
import { ConfirmDialog, Menu } from "../../ui/overlays";
import { TabBar } from "../../ui/TabBar";
import s from "./routines.module.css";

export function RoutinesPage() {
  const routines = useRoutines();
  const exercises = useExercises();
  const navigate = useNavigate();
  const [editMode, setEditMode] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [deletingPlan, setDeletingPlan] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const plans = useRunPlans();

  async function add() {
    const r = createRoutine("New Routine", await nextRoutinePosition());
    await putRoutine(r);
    navigate(`/routine/${r.id}`);
  }
  async function addPlan() {
    const p = createPlan();
    await putRunPlan(p);
    navigate(`/run-plan/${p.id}`);
  }
  const move = (i: number, d: -1 | 1) => {
    const ids = routines!.map((r) => r.id);
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    reorderRoutines(ids);
  };

  return (
    <Page>
      <TopBar start={((routines && routines.length > 0) || (plans && plans.length > 0)) && <Button size="sm" variant="secondary" onClick={() => setEditMode(!editMode)}>{editMode ? "Done" : "Edit"}</Button>}
        end={<IconButton icon={Plus} label="New routine or run plan" tone="accent" onClick={() => setAdding(true)} />} />
      <LargeTitle>Routines</LargeTitle>
      {routines && routines.length === 0 && plans && plans.length === 0 && (
        <EmptyState title="No routines yet" action={<><Button icon={Plus} onClick={add}>New routine</Button><Button variant="plain" icon={Footprints} onClick={addPlan}>New run plan</Button></>}>
          Plan your training days, then start a workout in one tap. You can also save any workout as a routine, or plan a run with steps, paces and repeats.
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
      {plans && plans.length > 0 && (
        <>
          <SectionHeader aside={`${plans.length}`}>Run plans</SectionHeader>
          <List>
            {plans.map((p) => (
              <ListRow key={p.id} icon={Footprints} label={p.name}
                sub={`${p.date ? formatPlanDate(p.date) : "Template"} · ${p.kind[0].toUpperCase()}${p.kind.slice(1)} · ${p.steps.map(describeItem).join(", ")}`}
                chevron={!editMode} onClick={editMode ? undefined : () => navigate(`/run-plan/${p.id}`)}
                end={editMode && <IconButton icon={Trash2} label={`Delete ${p.name}`} size="sm" tone="ghost" onClick={() => setDeletingPlan(p.id)} />} />
            ))}
          </List>
        </>
      )}
      {adding && (
        <Menu onClose={() => setAdding(false)} items={[
          { label: "New routine", icon: Dumbbell, onSelect: add },
          { label: "New run plan", icon: Footprints, onSelect: addPlan },
        ]} />
      )}
      {deletingPlan && (
        <ConfirmDialog message="Delete this run plan? Runs attached to it are kept as unplanned runs." confirmLabel="Delete"
          onCancel={() => setDeletingPlan(null)} onConfirm={async () => { await deleteRunPlan(deletingPlan); setDeletingPlan(null); }} />
      )}
      {deleting && (
        <ConfirmDialog message="Delete this routine? Workouts already logged from it are kept." confirmLabel="Delete"
          onCancel={() => setDeleting(null)} onConfirm={async () => { await deleteRoutine(deleting); setDeleting(null); }} />
      )}
      <TabBar />
    </Page>
  );
}
