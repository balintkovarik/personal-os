import { ChevronLeft, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { createExercise } from "../../data/repo";
import { CATEGORIES, type Category, type Exercise, type Workout } from "../../data/types";
import { Button, IconButton, SearchField, TextInput } from "../../ui/controls";
import { List, ListRow, SectionHeader } from "../../ui/layout";
import { Sheet } from "../../ui/overlays";

type Props = {
  title: string;
  exercises: Map<string, Exercise>;
  workouts: Workout[];
  onPick: (exerciseId: string) => void;
  onClose: () => void;
};

/** Search, recent exercises and categories; can create a new exercise on the spot. */
export function ExercisePicker({ title, exercises, workouts, onPick, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<Category | null>(null);
  const [creating, setCreating] = useState(false);
  const all = useMemo(() => [...exercises.values()].sort((a, b) => a.name.localeCompare(b.name)), [exercises]);

  const recent = useMemo(() => {
    const ids: string[] = [];
    for (const w of workouts) for (const b of w.blocks) if (!ids.includes(b.exerciseId) && exercises.has(b.exerciseId)) ids.push(b.exerciseId);
    return ids.slice(0, 6).map((id) => exercises.get(id)!);
  }, [workouts, exercises]);

  const q = query.trim().toLowerCase();
  const filtered = q ? all.filter((e) => e.name.toLowerCase().includes(q)) : category ? all.filter((e) => e.category === category) : null;
  const usedCategories = CATEGORIES.filter((c) => all.some((e) => e.category === c.id));

  if (creating) return <NewExercise initialName={query} onCancel={() => setCreating(false)} onCreated={(e) => onPick(e.id)} onClose={onClose} />;

  return (
    <Sheet title={category && !q ? CATEGORIES.find((c) => c.id === category)?.label : title} onClose={onClose}>
      <div>
        {category && !q && <Button variant="plain" icon={ChevronLeft} onClick={() => setCategory(null)}>All categories</Button>}
        <SearchField placeholder="Search exercises" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search exercises" />
      </div>

      {filtered ? (
        <List>
          {filtered.map((e) => <ListRow key={e.id} label={e.name} onClick={() => onPick(e.id)} />)}
          <ListRow label={q ? `Create “${query.trim()}”` : "New exercise"} icon={Plus} onClick={() => setCreating(true)} />
        </List>
      ) : (
        <>
          {recent.length > 0 && (
            <div>
              <SectionHeader>Recent</SectionHeader>
              <List>{recent.map((e) => <ListRow key={e.id} label={e.name} onClick={() => onPick(e.id)} />)}</List>
            </div>
          )}
          <div>
            <SectionHeader>Categories</SectionHeader>
            <List>
              {usedCategories.map((c) => <ListRow key={c.id} label={c.label} chevron onClick={() => setCategory(c.id)} />)}
              <ListRow label="New exercise" icon={Plus} onClick={() => setCreating(true)} />
            </List>
          </div>
        </>
      )}
    </Sheet>
  );
}

function NewExercise({ initialName, onCancel, onCreated, onClose }: {
  initialName: string; onCancel: () => void; onCreated: (e: Exercise) => void; onClose: () => void;
}) {
  const [name, setName] = useState(initialName);
  const [category, setCategory] = useState<Category>("other");
  return (
    <Sheet title="New exercise" onClose={onClose}>
      <IconButton icon={ChevronLeft} label="Back" size="sm" onClick={onCancel} />
      <TextInput placeholder="Name" value={name} autoFocus onChange={(e) => setName(e.target.value)} aria-label="Exercise name" />
      <List>
        {CATEGORIES.map((c) => (
          <ListRow key={c.id} label={c.label} onClick={() => setCategory(c.id)} value={c.id === category ? "✓" : ""} />
        ))}
      </List>
      <Button block disabled={!name.trim()} onClick={async () => onCreated(await createExercise(name, category))}>Add exercise</Button>
    </Sheet>
  );
}
