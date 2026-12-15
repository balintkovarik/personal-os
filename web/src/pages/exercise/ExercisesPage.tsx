import { ChevronLeft, Plus } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useCategoryNames, useExercises } from "../../app/hooks";
import { IconButton, SearchField } from "../../ui/controls";
import { LargeTitle, List, ListRow, Page, SectionHeader, TopBar } from "../../ui/layout";

/** Profile › Edit Exercises. */
export function ExercisesPage() {
  const navigate = useNavigate();
  const exercises = useExercises();
  const names = useCategoryNames();
  const [q, setQ] = useState("");
  const list = [...exercises.values()].filter((e) => e.name.toLowerCase().includes(q.trim().toLowerCase())).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Page tabs={false}>
      <TopBar start={<IconButton icon={ChevronLeft} label="Back" onClick={() => navigate(-1)} />}
        end={<IconButton icon={Plus} label="New exercise" tone="accent" onClick={() => navigate("/exercises/new/edit")} />} />
      <LargeTitle>Exercises</LargeTitle>
      <SearchField placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search exercises" />
      <SectionHeader aside={`${list.length}`}>All exercises</SectionHeader>
      <List>
        {list.map((e) => <ListRow key={e.id} label={e.name} sub={names.get(e.category) ?? e.category} chevron onClick={() => navigate(`/exercises/${e.id}/edit`)} />)}
      </List>
    </Page>
  );
}
