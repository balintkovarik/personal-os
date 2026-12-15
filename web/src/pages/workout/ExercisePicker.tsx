import { ChevronLeft, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { useCategories } from "../../app/hooks";
import { createExercise } from "../../data/repo";
import { EXERCISE_TYPES, type Exercise, type ExerciseType, type Workout } from "../../data/types";
import { Button, IconButton, SearchField, Segmented, TextInput } from "../../ui/controls";
import { List, ListRow, SectionHeader } from "../../ui/layout";
import { Sheet } from "../../ui/overlays";

type Props = {
  title: string;
  exercises: Map<string, Exercise>;
  workouts: Workout[];
  /** Picked exercises in order; `superset` when they should be done as one superset. */
  onPick: (exerciseIds: string[], superset: boolean) => void;
  onClose: () => void;
  /** Replacing an exercise: one pick only, no supersets. */
  single?: boolean;
};

/** Search, recent exercises and categories; Regular or Superset; can create a new exercise on the spot. */
export function ExercisePicker({ title, exercises, workouts, onPick, onClose, single }: Props) {
  const categories = useCategories();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [mode, setMode] = useState<"regular" | "superset">("regular");
  const [selected, setSelected] = useState<string[]>([]);
  const all = useMemo(() => [...exercises.values()].sort((a, b) => a.name.localeCompare(b.name)), [exercises]);

  const recent = useMemo(() => {
    const ids: string[] = [];
    for (const w of workouts) for (const b of w.blocks) if (!ids.includes(b.exerciseId) && exercises.has(b.exerciseId)) ids.push(b.exerciseId);
    return ids.slice(0, 6).map((id) => exercises.get(id)!);
  }, [workouts, exercises]);

  const q = query.trim().toLowerCase();
  const filtered = q ? all.filter((e) => e.name.toLowerCase().includes(q)) : category ? all.filter((e) => e.category === category) : null;
  const usedCategories = categories.filter((c) => all.some((e) => e.category === c.id));

  const pick = (id: string) => {
    if (single || mode === "regular") return onPick([id], false);
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  };
  const mark = (id: string) => (mode === "superset" && selected.includes(id) ? `${selected.indexOf(id) + 1}` : undefined);
  const row = (e: Exercise) => <ListRow key={e.id} label={e.name} value={mark(e.id)} onClick={() => pick(e.id)} />;

  if (creating) {
    return <NewExercise initialName={query} categoryId={category ?? "other"} onCancel={() => setCreating(false)} onClose={onClose}
      onCreated={(e) => { setCreating(false); pick(e.id); }} />;
  }

  return (
    <Sheet title={category && !q ? categories.find((c) => c.id === category)?.name : title} onClose={onClose}>
      <div>
        {category && !q && <Button variant="plain" icon={ChevronLeft} onClick={() => setCategory(null)}>All categories</Button>}
        <SearchField placeholder="Search exercises" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search exercises" />
      </div>
      {!single && (
        <Segmented label="Add as" value={mode} onChange={(m) => { setMode(m); setSelected([]); }}
          options={[{ value: "regular", label: "Regular" }, { value: "superset", label: "Superset" }]} />
      )}
      {mode === "superset" && (
        <Button block disabled={selected.length < 2} onClick={() => onPick(selected, true)}>
          {selected.length < 2 ? "Pick two or more exercises" : `Add superset (${selected.length})`}
        </Button>
      )}

      {filtered ? (
        <List>
          {filtered.map(row)}
          <ListRow label={q ? `Create “${query.trim()}”` : "New exercise"} icon={Plus} onClick={() => setCreating(true)} />
        </List>
      ) : (
        <>
          {recent.length > 0 && (
            <div>
              <SectionHeader>Recent</SectionHeader>
              <List>{recent.map(row)}</List>
            </div>
          )}
          <div>
            <SectionHeader>Categories</SectionHeader>
            <List>
              {usedCategories.map((c) => <ListRow key={c.id} label={c.name} chevron onClick={() => setCategory(c.id)} />)}
              <ListRow label="New exercise" icon={Plus} onClick={() => setCreating(true)} />
            </List>
          </div>
        </>
      )}
    </Sheet>
  );
}

function NewExercise({ initialName, categoryId, onCancel, onCreated, onClose }: {
  initialName: string; categoryId: string; onCancel: () => void; onCreated: (e: Exercise) => void; onClose: () => void;
}) {
  const categories = useCategories();
  const [name, setName] = useState(initialName);
  const [category, setCategory] = useState(categoryId);
  const [type, setType] = useState<ExerciseType>("weight_reps");
  return (
    <Sheet title="New exercise" onClose={onClose}>
      <IconButton icon={ChevronLeft} label="Back" size="sm" onClick={onCancel} />
      <TextInput placeholder="Name" value={name} autoFocus onChange={(e) => setName(e.target.value)} aria-label="Exercise name" />
      <SectionHeader>Category</SectionHeader>
      <select className="select" aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
        {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      <SectionHeader>Type</SectionHeader>
      <select className="select" aria-label="Exercise type" value={type} onChange={(e) => setType(e.target.value as ExerciseType)}>
        {EXERCISE_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label} ({t.detail.toLowerCase()})</option>)}
      </select>
      <Button block disabled={!name.trim()} onClick={async () => onCreated(await createExercise(name, category, type))}>Add exercise</Button>
    </Sheet>
  );
}
