import { Check, ChevronLeft } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useCategories, useExercises } from "../../app/hooks";
import { deleteExercise, exerciseUsage, newExercise, putExercise, transferExercise } from "../../data/repo";
import { EXERCISE_TYPES, type Exercise } from "../../data/types";
import { Button, IconButton, SearchField, TextArea, TextInput } from "../../ui/controls";
import { List, ListRow, Page, SectionHeader, TopBar } from "../../ui/layout";
import { ConfirmDialog, Sheet } from "../../ui/overlays";

type Picker = "category" | "type" | "factor" | "transfer" | "variant" | null;

/** Create (id "new") or edit an exercise: name, category, type, single arm/leg, bodyweight share, transfer, delete. */
export function ExerciseEditPage() {
  const { id = "new" } = useParams();
  const navigate = useNavigate();
  const exercises = useExercises();
  const categories = useCategories();
  const existing = exercises.get(id);
  const [draft, setDraft] = useState<Exercise | null>(id === "new" ? newExercise("", "other") : null);
  const [picker, setPicker] = useState<Picker>(null);
  const [confirm, setConfirm] = useState<null | { kind: "delete" } | { kind: "transfer"; to: Exercise }>(null);
  const [usage, setUsage] = useState<{ sets: number; routines: number } | null>(null);

  useEffect(() => { if (!draft && existing) setDraft(existing); }, [draft, existing]);
  useEffect(() => { if (id !== "new") exerciseUsage(id).then(setUsage); }, [id]);
  const others = useMemo(() => [...exercises.values()].filter((e) => e.id !== id).sort((a, b) => a.name.localeCompare(b.name)), [exercises, id]);

  if (!draft) return <Page tabs={false}><TopBar /></Page>;
  const set = (patch: Partial<Exercise>) => setDraft({ ...draft, ...patch });
  const type = EXERCISE_TYPES.find((t) => t.id === draft.type)!;
  const bodyweightType = draft.type === "bodyweight_reps" || draft.type === "assisted_bodyweight" || draft.type === "reps_only";
  const valid = draft.name.trim().length > 0;
  const duplicate = others.some((e) => e.name.trim().toLowerCase() === draft.name.trim().toLowerCase());

  async function save() {
    if (!valid || !draft) return;
    await putExercise({ ...draft, name: draft.name.trim() });
    navigate(-1);
  }

  return (
    <Page tabs={false}>
      <TopBar start={<IconButton icon={ChevronLeft} label="Back" onClick={() => navigate(-1)} />}
        title={id === "new" ? "New Exercise" : "Edit Exercise"}
        end={<IconButton icon={Check} label="Save" tone="accent" disabled={!valid} onClick={save} />} />

      <List>
        <ListRow label={<TextInput aria-label="Exercise name" placeholder="Name" value={draft.name} autoFocus={id === "new"} onChange={(e) => set({ name: e.target.value })} />} />
        <ListRow label="Category" value={categories.find((c) => c.id === draft.category)?.name ?? draft.category} chevron onClick={() => setPicker("category")} />
      </List>
      {duplicate && <SectionHeader>Another exercise already has this name.</SectionHeader>}

      <SectionHeader>Exercise type</SectionHeader>
      <List>
        <ListRow label={type.label} sub={type.detail} chevron onClick={() => setPicker("type")} />
      </List>

      <List>
        <ListRow label="Single leg / single arm" sub="Volume counts the weight twice" value={draft.unilateral ? "Yes" : "No"} onClick={() => set({ unilateral: !draft.unilateral })} />
        {bodyweightType && (
          <ListRow label="Bodyweight multiplier" sub="Share of bodyweight counted in volume" value={`${Math.round((draft.bodyweightFactor ?? 1) * 100)}%`} chevron onClick={() => setPicker("factor")} />
        )}
        <ListRow label="Variant of" sub="Keeps its own records, grouped with the base lift" value={draft.variantOf ? exercises.get(draft.variantOf)?.name ?? "–" : "None"} chevron onClick={() => setPicker("variant")} />
      </List>

      <SectionHeader>Notes</SectionHeader>
      <TextArea rows={3} placeholder="Technique cues, machine settings…" value={draft.notes ?? ""} onChange={(e) => set({ notes: e.target.value || undefined })} />

      {id !== "new" && (
        <>
          {usage && <SectionHeader>{usage.sets} logged sets · used in {usage.routines} {usage.routines === 1 ? "routine" : "routines"}</SectionHeader>}
          <List>
            <ListRow label="Transfer exercise data" sub="Move all history to another exercise, then delete this one" chevron onClick={() => setPicker("transfer")} />
          </List>
          <List>
            <ListRow label="Delete" danger onClick={() => setConfirm({ kind: "delete" })} />
          </List>
        </>
      )}

      {picker === "category" && (
        <Sheet title="Category" onClose={() => setPicker(null)}>
          <List>
            {categories.map((c) => <ListRow key={c.id} label={c.name} value={c.id === draft.category ? "✓" : ""} onClick={() => { set({ category: c.id }); setPicker(null); }} />)}
          </List>
        </Sheet>
      )}
      {picker === "type" && (
        <Sheet title="Exercise type" onClose={() => setPicker(null)}>
          <List>
            {EXERCISE_TYPES.map((t) => <ListRow key={t.id} label={t.label} sub={t.detail} value={t.id === draft.type ? "✓" : ""} onClick={() => { set({ type: t.id }); setPicker(null); }} />)}
          </List>
          {usage && usage.sets > 0 && <SectionHeader>Logged sets keep their values; only fields of the new type are shown.</SectionHeader>}
        </Sheet>
      )}
      {picker === "factor" && (
        <Sheet title="Bodyweight multiplier" onClose={() => setPicker(null)}>
          <p>The share of your bodyweight that counts in volume, e.g. about 70% for push-ups.</p>
          <input type="range" min={0} max={100} step={5} aria-label="Bodyweight multiplier" value={Math.round((draft.bodyweightFactor ?? 1) * 100)}
            onChange={(e) => set({ bodyweightFactor: Number(e.target.value) / 100 })} />
          <SectionHeader aside={`${Math.round((draft.bodyweightFactor ?? 1) * 100)}%`}>Multiplier</SectionHeader>
          <Button variant="secondary" onClick={() => set({ bodyweightFactor: undefined })}>Reset to 100%</Button>
        </Sheet>
      )}
      {(picker === "transfer" || picker === "variant") && (
        <ExerciseChooser title={picker === "transfer" ? "Transfer data to" : "Variant of"} exercises={others} allowNone={picker === "variant"}
          onClose={() => setPicker(null)}
          onPick={(e) => {
            setPicker(null);
            if (picker === "variant") set({ variantOf: e?.id });
            else if (e) setConfirm({ kind: "transfer", to: e });
          }} />
      )}
      {confirm?.kind === "delete" && (
        <ConfirmDialog message={`Delete ${draft.name}? Its ${usage?.sets ?? 0} logged sets are removed from every workout and it leaves all routines. This cannot be undone.`}
          confirmLabel="Delete" onCancel={() => setConfirm(null)}
          onConfirm={async () => { await deleteExercise(draft.id); navigate("/exercises", { replace: true }); }} />
      )}
      {confirm?.kind === "transfer" && (
        <ConfirmDialog message={`Move all history of ${draft.name} to ${confirm.to.name} and delete ${draft.name}?`}
          confirmLabel="Transfer" onCancel={() => setConfirm(null)}
          onConfirm={async () => { await transferExercise(draft.id, confirm.to.id); navigate(`/exercises/${confirm.to.id}/edit`, { replace: true }); }} />
      )}
    </Page>
  );
}

export function ExerciseChooser({ title, exercises, allowNone, onPick, onClose }: {
  title: string; exercises: Exercise[]; allowNone?: boolean; onPick: (e: Exercise | undefined) => void; onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const list = exercises.filter((e) => e.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Sheet title={title} onClose={onClose}>
      <SearchField placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search exercises" />
      <List>
        {allowNone && <ListRow label="None" onClick={() => onPick(undefined)} />}
        {list.map((e) => <ListRow key={e.id} label={e.name} onClick={() => onPick(e)} />)}
      </List>
    </Sheet>
  );
}
