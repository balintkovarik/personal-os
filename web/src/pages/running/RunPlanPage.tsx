import { useLiveQuery } from "dexie-react-hooks";
import { ArrowDown as ArrowDownIcon, ArrowUp as ArrowUpIcon, ChevronLeft, Copy, Footprints, MoreHorizontal, Plus, Repeat, Trash2 } from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useRuns } from "../../app/hooks";
import { useSettings } from "../../app/settings";
import { db } from "../../data/db";
import { deleteRunPlan, putRunPlan, updateRunPlan } from "../../data/repo";
import type { PlanItem, PlanKind, PlanStep, RepeatBlock, RunPlan } from "../../data/types";
import { PLAN_KINDS } from "../../data/types";
import { describeStep, duplicatePlan, formatDistance, formatDurationS, isBlock, MAX_REPEAT, planProblems, plannedTotals, runTime, formatPlanDate } from "../../domain/running";
import { Button, IconButton, LiveInput, Stepper, TextArea } from "../../ui/controls";
import { EmptyState, LargeTitle, List, ListRow, Page, SectionHeader, TopBar } from "../../ui/layout";
import { ConfirmDialog, Menu, Sheet } from "../../ui/overlays";
import { runSummary } from "./bits";
import s from "./running.module.css";
import { StepSheet } from "./StepSheet";

/** Where a step lives: top level (`[i]`) or inside a repeat block (`[i, j]`). */
type Path = [number] | [number, number];
type Overlay = { kind: "menu" } | { kind: "step"; path: Path; isNew?: boolean } | { kind: "block"; index: number } | { kind: "notes" } | { kind: "delete" } | null;

const NEW_STEP: PlanStep = { type: "run", distanceM: 1000 };

function swap<T>(list: T[], i: number, d: number): T[] {
  const j = i + d;
  if (j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

function mapStep(items: PlanItem[], path: Path, fn: (list: PlanStep[], i: number) => PlanStep[]): PlanItem[] {
  if (path.length === 1) return fn(items as PlanStep[], path[0]) as PlanItem[];
  return items.map((it, n) => (n === path[0] && isBlock(it) ? { ...it, steps: fn(it.steps, path[1]) } : it));
}

export function RunPlanPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const plan = useLiveQuery(() => db.runPlans.get(id), [id]);
  const runs = useRuns() ?? [];
  const settings = useSettings();
  const [overlay, setOverlay] = useState<Overlay>(null);

  const back = <IconButton icon={ChevronLeft} label="Back" onClick={() => navigate("/routines")} />;
  if (plan === undefined) return <Page tabs={false}><TopBar start={back} /></Page>;
  if (!plan) return <Page tabs={false}><TopBar start={back} /><EmptyState title="Run plan not found" /></Page>;
  const p = plan;
  const update = (fn: (p: RunPlan) => RunPlan) => updateRunPlan(p.id, fn);
  const setSteps = (fn: (items: PlanItem[]) => PlanItem[]) => update((x) => ({ ...x, steps: fn(x.steps) }));
  const totals = plannedTotals(p.steps);
  const done = runs.filter((r) => r.planId === p.id);
  const problems = planProblems(p);
  const stepAt = (path: Path): PlanStep | undefined => {
    const top = p.steps[path[0]];
    return path.length === 1 ? (top && !isBlock(top) ? top : undefined) : top && isBlock(top) ? top.steps[path[1]] : undefined;
  };
  const sheet = overlay?.kind === "step" ? stepAt(overlay.path) : undefined;
  const block = overlay?.kind === "block" ? p.steps[overlay.index] : undefined;

  const addStep = (type: PlanStep["type"] = "run") => {
    setSteps((items) => [...items, { ...NEW_STEP, type }]);
    setOverlay({ kind: "step", path: [p.steps.length], isNew: true });
  };
  const addBlock = () => {
    const b: RepeatBlock = { repeat: 4, steps: [{ type: "run", distanceM: 400 }, { type: "recovery", durationS: 90 }] };
    setSteps((items) => [...items, b]);
    setOverlay({ kind: "block", index: p.steps.length });
  };
  const addToBlock = (i: number) => {
    const b = p.steps[i];
    if (!isBlock(b)) return;
    setSteps((items) => items.map((it, n) => (n === i && isBlock(it) ? { ...it, steps: [...it.steps, { ...NEW_STEP }] } : it)));
    setOverlay({ kind: "step", path: [i, b.steps.length], isNew: true });
  };

  return (
    <Page tabs={false}>
      <TopBar start={back} end={<IconButton icon={MoreHorizontal} label="Run plan options" onClick={() => setOverlay({ kind: "menu" })} />} />
      <LargeTitle>{p.name}</LargeTitle>

      <List>
        <ListRow label={<LiveInput className={s.nameInput} aria-label="Plan name" value={p.name} placeholder="Name" onCommit={(name) => update((x) => ({ ...x, name }))} />} />
        <ListRow label="Type" end={
          <select aria-label="Run type" className={`${s.select} ${s.inline}`} value={p.kind} onChange={(e) => { const kind = e.target.value as PlanKind; update((x) => ({ ...x, kind })); }}>
            {PLAN_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
          </select>
        } />
        <ListRow label="Date" sub={p.date ? formatPlanDate(p.date) : "No date: a template"} end={
          <input type="date" aria-label="Planned date" className={`${s.select} ${s.inline}`} value={p.date ?? ""}
            onChange={(e) => { const date = e.target.value; update(({ date: _old, ...x }) => ({ ...x, ...(date ? { date } : {}) })); }} />
        } />
        <ListRow label="Notes" value={p.notes ? p.notes.slice(0, 24) + (p.notes.length > 24 ? "…" : "") : ""} chevron onClick={() => setOverlay({ kind: "notes" })} />
      </List>
      <p className={s.totals}>
        {[totals.distanceM ? `About ${formatDistance(totals.distanceM)}` : null, totals.durationS ? `about ${formatDurationS(totals.durationS)}` : null].filter(Boolean).join(", ") || "Totals appear once steps have a length and a pace"}
      </p>

      <SectionHeader aside={`${p.steps.length}`}>Steps</SectionHeader>
      {p.steps.map((item, i) => isBlock(item) ? (
        <div key={i} className={s.block}>
          <div className={s.blockHead}>
            <span>Repeat {item.repeat}×</span>
            <button type="button" onClick={() => setOverlay({ kind: "block", index: i })} aria-label={`Edit repeat block ${i + 1}`}>Edit</button>
          </div>
          <List>
            {item.steps.map((st, j) => <ListRow key={j} label={describeStep(st)} sub={<span className={s.stepType}>Step {j + 1}</span>} chevron onClick={() => setOverlay({ kind: "step", path: [i, j] })} />)}
          </List>
          <div className={s.actions}><Button variant="plain" size="sm" icon={Plus} onClick={() => addToBlock(i)}>Add step to block</Button></div>
        </div>
      ) : (
        <div key={i}>
          <List><ListRow label={describeStep(item)} chevron onClick={() => setOverlay({ kind: "step", path: [i] })} /></List>
          <div className={s.gap} />
        </div>
      ))}
      <div className={s.actions}>
        <Button variant="tinted" icon={Plus} onClick={() => addStep()}>Add step</Button>
        <Button variant="tinted" icon={Repeat} onClick={addBlock}>Add repeat block</Button>
      </div>
      {problems.length > 0 && <p className={s.error} role="alert">{problems[0]} It will not sync until this is fixed.</p>}

      <SectionHeader>Result</SectionHeader>
      {done.length > 0 ? (
        <List>
          {done.map((r) => <ListRow key={r.id} label={runSummary(r)} sub={runTime(r) ? "Plan vs actual" : undefined} chevron onClick={() => navigate(`/run/${r.id}`)} />)}
        </List>
      ) : (
        <Button variant="secondary" block icon={Footprints} onClick={() => navigate(`/runs/new?plan=${p.id}`)}>Add the result</Button>
      )}
      <div className={s.gap} />

      {overlay?.kind === "menu" && (
        <Menu onClose={() => setOverlay(null)} items={[
          { label: "Duplicate", icon: Copy, onSelect: async () => { const c = duplicatePlan(p); await putRunPlan(c); navigate(`/run-plan/${c.id}`); } },
          "divider",
          { label: "Delete run plan", icon: Trash2, danger: true, onSelect: () => setOverlay({ kind: "delete" }) },
        ]} />
      )}
      {overlay?.kind === "delete" && (
        <ConfirmDialog message="Delete this run plan? Runs attached to it are kept as unplanned runs." confirmLabel="Delete"
          onCancel={() => setOverlay(null)} onConfirm={async () => { await deleteRunPlan(p.id); navigate("/routines", { replace: true }); }} />
      )}
      {overlay?.kind === "notes" && (
        <Sheet title="Notes" onClose={() => setOverlay(null)}>
          <TextArea aria-label="Notes" rows={5} defaultValue={p.notes ?? ""} onBlur={(e) => { const notes = e.target.value; update(({ notes: _n, ...x }) => ({ ...x, ...(notes.trim() ? { notes } : {}) })); }} />
          <div className={s.actions}><Button onClick={() => setOverlay(null)}>Done</Button></div>
        </Sheet>
      )}
      {overlay?.kind === "step" && sheet && (
        <StepSheet key={overlay.path.join("-")} step={sheet} settings={settings} title={overlay.isNew ? "New step" : "Step"}
          onClose={() => setOverlay(null)}
          onSave={(next) => { setSteps((items) => mapStep(items, overlay.path, (l, i) => l.map((x, n) => (n === i ? next : x)))); setOverlay(null); }}
          onDuplicate={() => { setSteps((items) => mapStep(items, overlay.path, (l, i) => [...l.slice(0, i + 1), { ...l[i] }, ...l.slice(i + 1)])); setOverlay(null); }}
          onDelete={() => {
            setSteps((items) => {
              const out = mapStep(items, overlay.path, (l, i) => l.filter((_, n) => n !== i));
              return out.filter((it) => !(isBlock(it) && it.steps.length === 0));
            });
            setOverlay(null);
          }}
          onMove={(d) => { setSteps((items) => mapStep(items, overlay.path, (l, i) => swap(l, i, d))); setOverlay(null); }} />
      )}
      {overlay?.kind === "block" && block && isBlock(block) && (
        <Sheet title="Repeat block" onClose={() => setOverlay(null)}>
          <div className={s.field}>
            <span className={s.label}>Repeat</span>
            <Stepper label="Repetitions" value={block.repeat} min={2} max={MAX_REPEAT} format={(v) => `${v}×`}
              onChange={(v) => setSteps((items) => items.map((it, n) => (n === overlay.index && isBlock(it) ? { ...it, repeat: v } : it)))} />
          </div>
          <p className={s.hint}>{block.steps.map(describeStep).join(" then ")}. Tap a step in the list to change it.</p>
          <div className={s.actions}>
            <IconButton icon={ArrowUpIcon} label="Move block up" onClick={() => { setSteps((items) => swap(items, overlay.index, -1)); setOverlay(null); }} />
            <IconButton icon={ArrowDownIcon} label="Move block down" onClick={() => { setSteps((items) => swap(items, overlay.index, 1)); setOverlay(null); }} />
            <Button variant="secondary" size="sm" onClick={() => { setSteps((items) => items.flatMap((it, n) => (n === overlay.index && isBlock(it) ? it.steps : [it]))); setOverlay(null); }}>Ungroup</Button>
            <Button variant="danger" size="sm" icon={Trash2} onClick={() => { setSteps((items) => items.filter((_, n) => n !== overlay.index)); setOverlay(null); }}>Delete block</Button>
          </div>
          <div className={s.actions}><Button onClick={() => setOverlay(null)}>Done</Button></div>
        </Sheet>
      )}
    </Page>
  );
}
