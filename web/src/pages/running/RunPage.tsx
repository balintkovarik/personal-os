import { useLiveQuery } from "dexie-react-hooks";
import { ChevronLeft, Link2, MoreHorizontal, Trash2, Unlink } from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useRunPlans, useRuns } from "../../app/hooks";
import { useSettings } from "../../app/settings";
import { db } from "../../data/db";
import { deleteRun, linkRun } from "../../data/repo";
import type { Run } from "../../data/types";
import {
  actualPace, comparePlan, describeStep, formatClockS, formatDistance, formatPace, formatPlanDate, linkChoices, localDate, proposePlan, runTime,
  STATUS_TEXT, type Comparison,
} from "../../domain/running";
import { Button, IconButton } from "../../ui/controls";
import { EmptyState, LargeTitle, List, ListRow, Page, SectionHeader, TopBar } from "../../ui/layout";
import { ConfirmDialog, Menu, Sheet } from "../../ui/overlays";
import { StatusChip, StepLines, statusTone } from "./bits";
import s from "./running.module.css";

const SOURCE: Record<Run["source"], string> = { manual: "Entered by hand", fit: "FIT file", gpx: "GPX file", tcx: "TCX file" };

export function RunPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const run = useLiveQuery(() => db.runs.get(id), [id]);
  const plans = useRunPlans() ?? [];
  const runs = useRuns() ?? [];
  const settings = useSettings();
  const [overlay, setOverlay] = useState<"menu" | "delete" | "link" | null>(null);
  const [notice, setNotice] = useState("");

  const back = <IconButton icon={ChevronLeft} label="Back" onClick={() => navigate(-1)} />;
  if (run === undefined) return <Page tabs={false}><TopBar start={back} /></Page>;
  if (!run) return <Page tabs={false}><TopBar start={back} /><EmptyState title="Run not found" /></Page>;

  const plan = plans.find((p) => p.id === run.planId);
  const linked = new Set(runs.filter((r) => r.id !== run.id && r.planId).map((r) => r.planId!));
  const suggestion = !plan ? proposePlan(run, plans, linked, settings.timeZone) : null;
  const cmp = plan ? comparePlan(plan, run, settings) : null;
  const t = runTime(run);
  const pace = actualPace(run);
  const when = new Date(run.startedAt).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: settings.timeZone || "Europe/Budapest" });

  async function attach(planId: string, replace = false) {
    const r = await linkRun(run!.id, planId, replace);
    if (r === "already-linked") setNotice("This run is already linked to another plan. Detach it first, or use Change plan.");
    setOverlay(null);
  }

  return (
    <Page tabs={false}>
      <TopBar start={back} end={<IconButton icon={MoreHorizontal} label="Run options" onClick={() => setOverlay("menu")} />} />
      <LargeTitle>{run.name || "Run"}</LargeTitle>
      <p className={s.totals}>{when} · {SOURCE[run.source]}</p>

      <div className={s.statGrid}>
        <Stat label="Distance" value={formatDistance(run.distanceM)} />
        <Stat label="Time" value={t ? formatClockS(t) : "–"} />
        <Stat label="Pace" value={pace ? `${formatPace(pace)}/km` : "–"} />
        <Stat label="Avg heart rate" value={run.avgHr ? `${run.avgHr} bpm` : "–"} />
        <Stat label="Max heart rate" value={run.maxHr ? `${run.maxHr} bpm` : "–"} />
        <Stat label="Climb" value={run.elevationGainM !== undefined ? `${Math.round(run.elevationGainM)} m` : "–"} />
      </div>
      {run.notes && <p className={s.hint}>{run.notes}</p>}
      {notice && <p className={s.error} role="alert">{notice}</p>}

      {plan && cmp ? (
        <>
          <SectionHeader aside={plan.date ? formatPlanDate(plan.date) : undefined}>Plan vs actual</SectionHeader>
          <div className={s.card} data-testid="plan-vs-actual">
            <div className={s.cardTitle}>
              <button type="button" className={s.nameInput} onClick={() => navigate(`/run-plan/${plan.id}`)}>{plan.name}</button>
              <StatusChip status={cmp.headline} />
            </div>
            <StepLines plan={plan} />
          </div>
          <List>
            <CmpRow name="Distance" status={cmp.distance.status}
              values={cmp.distance.plannedM ? `Planned ${formatDistance(cmp.distance.plannedM)} · actual ${formatDistance(run.distanceM)}${cmp.distance.diffPct !== undefined ? ` (${signed(cmp.distance.diffPct)}%)` : ""}` : `Actual ${formatDistance(run.distanceM)}; the plan has no total distance`} />
            <CmpRow name="Time" status={cmp.time.status}
              values={cmp.time.plannedS && t ? `Planned ${formatClockS(cmp.time.plannedS)} · actual ${formatClockS(t)}${cmp.time.diffPct !== undefined ? ` (${signed(cmp.time.diffPct)}%)` : ""}` : t ? `Actual ${formatClockS(t)}` : "No time recorded"} />
            <CmpRow name="Pace" status={cmp.pace.status}
              values={cmp.pace.plannedFastS !== undefined ? `Target ${formatPace(cmp.pace.plannedFastS)}${cmp.pace.plannedSlowS !== cmp.pace.plannedFastS ? `-${formatPace(cmp.pace.plannedSlowS!)}` : ""}/km · actual ${formatPace(cmp.pace.actualS!)}/km` : cmp.pace.actualS ? `Actual ${formatPace(cmp.pace.actualS)}/km; the plan has no single pace target, see the steps` : "–"} />
            <CmpRow name="Heart rate" status={cmp.hr.status}
              values={cmp.hr.targetMin !== undefined ? `Target ${cmp.hr.targetMin}-${cmp.hr.targetMax} bpm · average ${cmp.hr.avg} bpm` : cmp.hr.avg ? `Average ${cmp.hr.avg} bpm${cmp.hr.max ? `, max ${cmp.hr.max}` : ""}` : "No heart rate recorded"} />
          </List>
          <StepResults cmp={cmp} />
        </>
      ) : (
        <>
          <SectionHeader>Plan</SectionHeader>
          {suggestion && (
            <div className={s.card}>
              <div className={s.cardTitle}>Suggested: {suggestion.name}</div>
              <p className={s.cardSub}>Planned for {formatPlanDate(localDate(run.startedAt, settings.timeZone))}, not done yet.</p>
              <div className={s.actions}><Button onClick={() => attach(suggestion.planId)}>Attach to this plan</Button></div>
            </div>
          )}
          <List><ListRow label="Unplanned run" sub={plans.length ? "Not linked to a plan" : "No run plans yet"} chevron={plans.length > 0} onClick={plans.length ? () => setOverlay("link") : undefined} /></List>
        </>
      )}

      {(!cmp || !cmp.steps) && run.laps && run.laps.length > 0 && (
        <>
          <SectionHeader aside={`${run.laps.length}`}>Laps</SectionHeader>
          <List>
            {run.laps.map((l, i) => <ListRow key={i} label={`${i + 1}. ${formatDistance(l.distanceM)}`} sub={l.avgHr ? `${l.avgHr} bpm` : undefined}
              value={`${formatClockS(l.timeS)}${l.distanceM > 0 ? ` · ${formatPace(l.timeS / (l.distanceM / 1000))}/km` : ""}`} />)}
          </List>
        </>
      )}
      {run.source !== "manual" && <p className={s.privacy}>Only this summary is stored. The route and GPS points in the {run.source.toUpperCase()} file were discarded, and the file itself was not kept.</p>}

      {overlay === "menu" && (
        <Menu onClose={() => setOverlay(null)} items={[
          { label: plan ? "Change plan" : "Link to a plan", icon: Link2, onSelect: () => setOverlay("link") },
          ...(plan ? [{ label: "Detach from plan", icon: Unlink, onSelect: async () => { await linkRun(run.id, null); setOverlay(null); } }] : []),
          "divider" as const,
          { label: "Delete run", icon: Trash2, danger: true, onSelect: () => setOverlay("delete") },
        ]} />
      )}
      {overlay === "delete" && <ConfirmDialog message="Delete this run?" confirmLabel="Delete" onCancel={() => setOverlay(null)} onConfirm={async () => { await deleteRun(run.id); navigate("/", { replace: true }); }} />}
      {overlay === "link" && (
        <Sheet title={plan ? "Change plan" : "Link to a plan"} onClose={() => setOverlay(null)}>
          <p className={s.hint}>Plans planned for this run's day come first. A plan already done by another run is marked.</p>
          <List>
            {linkChoices(run, plans, settings.timeZone).map((p) => (
              <ListRow key={p.id} label={p.name} sub={`${p.date ? formatPlanDate(p.date) : "Template"}${linked.has(p.id) ? " · already done" : ""}`}
                value={p.id === run.planId ? "Linked" : undefined} onClick={() => attach(p.id, true)} />
            ))}
          </List>
        </Sheet>
      )}
    </Page>
  );
}

const signed = (n: number) => `${n > 0 ? "+" : ""}${n}`;

function Stat({ label, value }: { label: string; value: string }) {
  return <div className={s.stat}><span className={`${s.statValue} num`}>{value}</span><span className={s.statLabel}>{label}</span></div>;
}

function CmpRow({ name, status, values }: { name: string; status: Comparison["headline"]; values: string }) {
  return (
    <div className={s.cmpRow}>
      <span className={s.cmpName}>{name}</span>
      <span className={`${s.cmpStatus} ${statusTone(status)}`}>{STATUS_TEXT[status]}</span>
      <span className={s.cmpValues}>{values}</span>
    </div>
  );
}

function StepResults({ cmp }: { cmp: Comparison }) {
  if (!cmp.steps) return null;
  return (
    <>
      <SectionHeader aside={`${cmp.steps.length}`}>Step by step</SectionHeader>
      <List>
        {cmp.steps.map((r) => (
          <div key={r.index} className={s.cmpRow}>
            <span className={s.cmpName}>{describeStep(r.step)}</span>
            <span className={`${s.cmpStatus} ${statusTone(r.status)}`}>{r.status === "no_target" ? "–" : STATUS_TEXT[r.status].replace(" than planned", "").replace("the target", "target")}</span>
            <span className={s.cmpValues}>
              {formatDistance(r.lap.distanceM)} in {formatClockS(r.lap.timeS)}
              {r.lap.distanceM > 0 ? ` · ${formatPace(r.lap.timeS / (r.lap.distanceM / 1000))}/km` : ""}{r.lap.avgHr ? ` · ${r.lap.avgHr} bpm` : ""}
            </span>
          </div>
        ))}
      </List>
    </>
  );
}
