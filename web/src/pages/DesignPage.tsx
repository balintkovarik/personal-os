import { ChevronLeft, Plus, Settings, Trash2 } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, IconButton, SearchField, Segmented, TextInput } from "../ui/controls";
import { Card, EmptyState, LargeTitle, List, ListRow, Page, SectionHeader, TopBar } from "../ui/layout";
import { ConfirmDialog, Sheet } from "../ui/overlays";
import s from "./DesignPage.module.css";

const COLORS = [
  "--brand-accent", "--color-accent", "--color-accent-subtle", "--color-bg", "--color-surface", "--color-surface-raised",
  "--color-surface-sunken", "--color-border", "--color-text", "--color-text-muted", "--color-text-subtle",
  "--color-danger", "--color-danger-subtle", "--color-warning",
];
const SPACES = ["--space-1", "--space-2", "--space-3", "--space-4", "--space-6", "--space-8"];

/** Every token and component in one place, to check light and dark mode side by side. */
export function DesignPage() {
  const navigate = useNavigate();
  const [seg, setSeg] = useState("normal");
  const [sheet, setSheet] = useState(false);
  const [dialog, setDialog] = useState(false);
  return (
    <Page tabs={false}>
      <TopBar start={<IconButton icon={ChevronLeft} label="Back" onClick={() => navigate(-1)} />} title="Design system" />
      <LargeTitle>Design system</LargeTitle>
      <div className={s.grid}>
        <SectionHeader>Colour tokens</SectionHeader>
        <div className={s.swatches}>
          {COLORS.map((c) => (
            <div key={c} className={s.swatch}>
              <div className={s.chip} style={{ background: `var(${c})` }} />
              <code>{c}</code>
            </div>
          ))}
        </div>

        <SectionHeader>Type</SectionHeader>
        <Card className={s.type}>
          <p style={{ fontSize: "var(--text-display)", fontWeight: "var(--weight-bold)" }}>Display</p>
          <p style={{ fontSize: "var(--text-title)", fontWeight: "var(--weight-semibold)" }}>Title</p>
          <p style={{ fontSize: "var(--text-body)" }}>Body text, 82.5 kg × 8</p>
          <p style={{ fontSize: "var(--text-small)", color: "var(--color-text-muted)" }}>Small muted text</p>
        </Card>

        <SectionHeader>Spacing</SectionHeader>
        <Card>
          {SPACES.map((sp) => (
            <div key={sp} style={{ display: "grid", gridTemplateColumns: "var(--size-16) 1fr", alignItems: "center", gap: "var(--space-2)" }}>
              <code>{sp}</code>
              <div className={s.spaceBar} style={{ width: `var(${sp})` }} />
            </div>
          ))}
        </Card>

        <SectionHeader>Buttons</SectionHeader>
        <div className={s.row}>
          <Button>Primary</Button>
          <Button variant="tinted" icon={Plus}>Tinted</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="plain">Plain</Button>
          <Button variant="danger" icon={Trash2}>Danger</Button>
          <Button size="sm">Small</Button>
          <Button disabled>Disabled</Button>
        </div>
        <div className={s.row}>
          <IconButton icon={Settings} label="Default" />
          <IconButton icon={Plus} label="Accent" tone="accent" />
          <IconButton icon={Settings} label="Ghost" tone="ghost" />
          <IconButton icon={Settings} label="Small" size="sm" />
        </div>

        <SectionHeader>Inputs</SectionHeader>
        <Segmented label="Demo" value={seg} onChange={setSeg} options={[{ value: "normal", label: "Normal" }, { value: "warmup", label: "Warm-up" }, { value: "drop", label: "Drop set" }]} />
        <SearchField placeholder="Search exercises" />
        <TextInput placeholder="Text input" />

        <SectionHeader>Lists</SectionHeader>
        <List>
          <ListRow label="Row with value" value="Latest" chevron onClick={() => {}} />
          <ListRow label="Row with subtitle" sub="Secondary text" />
          <ListRow label="Danger row" icon={Trash2} danger onClick={() => {}} />
        </List>

        <SectionHeader>Overlays</SectionHeader>
        <div className={s.row}>
          <Button variant="secondary" onClick={() => setSheet(true)}>Open sheet</Button>
          <Button variant="secondary" onClick={() => setDialog(true)}>Open dialog</Button>
        </div>
        <EmptyState title="Empty state">Explains what goes here and how to start.</EmptyState>
      </div>
      {sheet && <Sheet title="Sheet" onClose={() => setSheet(false)}><p>Sheets hold secondary actions.</p></Sheet>}
      {dialog && <ConfirmDialog message="Confirm a destructive action?" confirmLabel="Delete" onCancel={() => setDialog(false)} onConfirm={() => setDialog(false)} />}
    </Page>
  );
}
