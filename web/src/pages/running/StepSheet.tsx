import { ArrowDown, ArrowUp, Copy, Trash2 } from "lucide-react";
import { useState } from "react";
import type { PlanStep, Settings, StepTarget, StepType } from "../../data/types";
import { STEP_TYPES } from "../../data/types";
import { formatClockS, formatPace, hrBounds, parseClock, parsePace } from "../../domain/running";
import { Button, IconButton, Segmented, TextInput } from "../../ui/controls";
import { Sheet } from "../../ui/overlays";
import s from "./running.module.css";

type TargetKind = "none" | "pace" | "hrZone" | "hrRange" | "rpe" | "max";

const kindOf = (t?: StepTarget): TargetKind => (!t ? "none" : t.kind === "hr" ? ("zone" in t ? "hrZone" : "hrRange") : t.kind);

/** Edit one step. Changes apply with Done; the form tells what is wrong instead of saving something the server would refuse. */
export function StepSheet({ step, settings, title, onSave, onClose, onDuplicate, onDelete, onMove }: {
  step: PlanStep; settings: Settings; title: string; onSave: (s: PlanStep) => void; onClose: () => void;
  onDuplicate: () => void; onDelete: () => void; onMove?: (d: -1 | 1) => void;
}) {
  const [type, setType] = useState<StepType>(step.type);
  const [by, setBy] = useState<"time" | "distance">(step.distanceM !== undefined ? "distance" : "time");
  const [time, setTime] = useState(step.durationS ? formatClockS(step.durationS) : "");
  const [dist, setDist] = useState(step.distanceM !== undefined ? String(step.distanceM) : "");
  const [kind, setKind] = useState<TargetKind>(kindOf(step.target));
  const t = step.target;
  const [fast, setFast] = useState(t?.kind === "pace" ? formatPace(t.fastS) : "");
  const [slow, setSlow] = useState(t?.kind === "pace" ? formatPace(t.slowS) : "");
  const [zone, setZone] = useState(t?.kind === "hr" && "zone" in t ? t.zone : 2);
  const [lo, setLo] = useState(t?.kind === "hr" && "minBpm" in t ? String(t.minBpm) : "");
  const [hi, setHi] = useState(t?.kind === "hr" && "maxBpm" in t ? String(t.maxBpm) : "");
  const [rpe, setRpe] = useState(t?.kind === "rpe" ? String(t.value) : "7");
  const [note, setNote] = useState(step.note ?? "");
  const [problem, setProblem] = useState("");

  function build(): PlanStep | string {
    const out: PlanStep = { type };
    if (by === "time") {
      const sec = parseClock(time);
      if (!sec || sec > 86400) return "Enter a duration like 15:00 or 90 (minutes).";
      out.durationS = sec;
    } else {
      const m = Number(dist.replace(",", "."));
      if (!Number.isFinite(m) || m < 1 || m > 100000) return "Enter a distance in metres, like 400 or 6000.";
      out.distanceM = Math.round(m * 10) / 10;
    }
    if (kind === "pace") {
      const f = parsePace(fast), sl = parsePace(slow || fast);
      if (f === null || sl === null) return "Enter paces as minutes:seconds per km, between 2:00 and 20:00, like 4:20.";
      if (f > sl) return "The fast pace must be quicker (a smaller time) than the slow pace.";
      out.target = { kind: "pace", fastS: f, slowS: sl };
    } else if (kind === "hrZone") out.target = { kind: "hr", zone };
    else if (kind === "hrRange") {
      const a = Number(lo), b = Number(hi);
      if (!(a >= 30 && b <= 250 && a <= b)) return "Enter heart rates between 30 and 250 bpm, lowest first.";
      out.target = { kind: "hr", minBpm: a, maxBpm: b };
    } else if (kind === "rpe") {
      const v = Number(rpe);
      if (!(v >= 1 && v <= 10)) return "Effort (RPE) is from 1 to 10.";
      out.target = { kind: "rpe", value: v };
    } else if (kind === "max") out.target = { kind: "max" };
    if (note.trim()) out.note = note.trim().slice(0, 500);
    return out;
  }
  function done() {
    const r = build();
    if (typeof r === "string") return setProblem(r);
    onSave(r);
  }
  const zoneText = (z: number) => {
    const b = hrBounds({ kind: "hr", zone: z }, settings);
    return `Zone ${z}${b ? ` (${b[0]}-${b[1]} bpm)` : ""}`;
  };

  return (
    <Sheet title={title} onClose={onClose}>
      <div className={s.field}>
        <label className={s.label} htmlFor="step-type">Type</label>
        <select id="step-type" className={s.select} value={type} onChange={(e) => setType(e.target.value as StepType)}>
          {STEP_TYPES.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select>
      </div>
      <div className={s.field}>
        <span className={s.label}>Length</span>
        <Segmented<"time" | "distance"> label="Length by" value={by} onChange={setBy} options={[{ value: "time", label: "Time" }, { value: "distance", label: "Distance" }]} />
        {by === "time"
          ? <TextInput aria-label="Duration" inputMode="numeric" placeholder="15:00 (minutes:seconds)" value={time} onChange={(e) => setTime(e.target.value)} />
          : <TextInput aria-label="Distance in metres" inputMode="decimal" placeholder="400 (metres)" value={dist} onChange={(e) => setDist(e.target.value)} />}
      </div>
      <div className={s.field}>
        <label className={s.label} htmlFor="step-target">Target</label>
        <select id="step-target" className={s.select} value={kind} onChange={(e) => setKind(e.target.value as TargetKind)}>
          <option value="none">None</option>
          <option value="pace">Pace range</option>
          <option value="hrZone">Heart-rate zone</option>
          <option value="hrRange">Heart-rate range</option>
          <option value="rpe">Effort (RPE)</option>
          <option value="max">Max effort</option>
        </select>
        {kind === "pace" && (
          <div className={s.fieldRow}>
            <TextInput aria-label="Fast pace per km" placeholder="Fast, e.g. 4:15" value={fast} onChange={(e) => setFast(e.target.value)} />
            <TextInput aria-label="Slow pace per km" placeholder="Slow, e.g. 4:25" value={slow} onChange={(e) => setSlow(e.target.value)} />
          </div>
        )}
        {kind === "hrZone" && (
          <select aria-label="Heart-rate zone" className={s.select} value={zone} onChange={(e) => setZone(Number(e.target.value))}>
            {[1, 2, 3, 4, 5].map((z) => <option key={z} value={z}>{zoneText(z)}</option>)}
          </select>
        )}
        {kind === "hrRange" && (
          <div className={s.fieldRow}>
            <TextInput aria-label="Lowest heart rate" inputMode="numeric" placeholder="From bpm" value={lo} onChange={(e) => setLo(e.target.value)} />
            <TextInput aria-label="Highest heart rate" inputMode="numeric" placeholder="To bpm" value={hi} onChange={(e) => setHi(e.target.value)} />
          </div>
        )}
        {kind === "rpe" && <TextInput aria-label="Effort from 1 to 10" inputMode="decimal" value={rpe} onChange={(e) => setRpe(e.target.value)} />}
        {kind === "hrZone" && !settings.maxHr && !settings.thresholdHr && <p className={s.hint}>Set your max or threshold heart rate in Settings to see zones as bpm.</p>}
      </div>
      <div className={s.field}>
        <label className={s.label} htmlFor="step-note">Note</label>
        <TextInput id="step-note" value={note} placeholder="Optional" onChange={(e) => setNote(e.target.value)} />
      </div>
      {problem && <p className={s.error} role="alert">{problem}</p>}
      <Button block onClick={done}>Done</Button>
      <div className={s.actions}>
        {onMove && <IconButton icon={ArrowUp} label="Move step up" onClick={() => onMove(-1)} />}
        {onMove && <IconButton icon={ArrowDown} label="Move step down" onClick={() => onMove(1)} />}
        <Button variant="secondary" size="sm" icon={Copy} onClick={onDuplicate}>Duplicate</Button>
        <Button variant="danger" size="sm" icon={Trash2} onClick={onDelete}>Delete</Button>
      </div>
    </Sheet>
  );
}
