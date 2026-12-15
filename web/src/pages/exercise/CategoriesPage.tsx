import { ArrowDown, ArrowUp, ChevronLeft, Plus } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useCategories, useExercises } from "../../app/hooks";
import { createCategory, deleteCategory, putCategory, reorderCategories } from "../../data/repo";
import type { Category } from "../../data/types";
import { Button, IconButton, TextInput } from "../../ui/controls";
import { LargeTitle, List, ListRow, Page, SectionHeader, TopBar } from "../../ui/layout";
import { Sheet } from "../../ui/overlays";

/** Profile › Edit Categories: add, rename, reorder, delete (exercises move to another category). */
export function CategoriesPage() {
  const navigate = useNavigate();
  const categories = useCategories();
  const exercises = useExercises();
  const [editing, setEditing] = useState<Category | "new" | null>(null);
  const count = (id: string) => [...exercises.values()].filter((e) => e.category === id).length;
  const move = (i: number, d: -1 | 1) => {
    const ids = categories.map((c) => c.id);
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    reorderCategories(ids);
  };
  return (
    <Page tabs={false}>
      <TopBar start={<IconButton icon={ChevronLeft} label="Back" onClick={() => navigate(-1)} />}
        end={<IconButton icon={Plus} label="New category" tone="accent" onClick={() => setEditing("new")} />} />
      <LargeTitle>Categories</LargeTitle>
      <List>
        {categories.map((c, i) => (
          <ListRow key={c.id} label={c.name} sub={`${count(c.id)} exercises`} onClick={() => setEditing(c)} end={
            <span onClick={(e) => e.stopPropagation()}>
              <IconButton icon={ArrowUp} label={`Move ${c.name} up`} size="sm" tone="ghost" disabled={i === 0} onClick={() => move(i, -1)} />
              <IconButton icon={ArrowDown} label={`Move ${c.name} down`} size="sm" tone="ghost" disabled={i === categories.length - 1} onClick={() => move(i, 1)} />
            </span>
          } />
        ))}
      </List>
      {editing && <CategorySheet category={editing === "new" ? null : editing} others={categories.filter((c) => editing === "new" || c.id !== editing.id)}
        count={editing === "new" ? 0 : count(editing.id)} onClose={() => setEditing(null)} />}
    </Page>
  );
}

function CategorySheet({ category, others, count, onClose }: { category: Category | null; others: Category[]; count: number; onClose: () => void }) {
  const [name, setName] = useState(category?.name ?? "");
  const [moveTo, setMoveTo] = useState(others[0]?.id ?? "");
  const [deleting, setDeleting] = useState(false);
  return (
    <Sheet title={category ? "Edit category" : "New category"} onClose={onClose}>
      <TextInput aria-label="Category name" placeholder="Name" value={name} autoFocus onChange={(e) => setName(e.target.value)} />
      <Button block disabled={!name.trim()} onClick={async () => {
        if (category) await putCategory({ ...category, name: name.trim() });
        else await createCategory(name);
        onClose();
      }}>Save</Button>
      {category && !deleting && others.length > 0 && <Button variant="danger" block onClick={() => setDeleting(true)}>Delete category</Button>}
      {category && deleting && (
        <>
          <SectionHeader>{count ? `Move its ${count} exercises to` : "Delete this category?"}</SectionHeader>
          {count > 0 && (
            <select className="select" aria-label="Move exercises to" value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
              {others.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          )}
          <Button variant="danger" block onClick={async () => { await deleteCategory(category.id, moveTo); onClose(); }}>Delete</Button>
        </>
      )}
    </Sheet>
  );
}
