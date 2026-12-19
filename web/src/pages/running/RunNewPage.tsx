import { ChevronLeft, FileUp } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useRunPlans, useRuns } from "../../app/hooks";
import { useSettings } from "../../app/settings";
import { newId, nowIso } from "../../data/ids";
import { putRun, runFromFile } from "../../data/repo";
import { getSyncStatus } from "../../data/sync";
import type { Run } from "../../data/types";
import {
  formatClockS, formatDistance, formatPace, formatPlanDate, linkChoices, localDate, parseClock, proposePlan, runTime, todayLocal, zonedToUtc,
} from "../../domain/running";
import { Button, IconButton, Segmented, TextArea, TextInput } from "../../ui/controls";
import { LargeTitle, Page, SectionHeader, TopBar } from "../../ui/layout";
import s from "./running.module.css";

const MAX_BYTES = 5 * 1024 * 1024;

type Draft = Omit<Run, "id" | "updatedAt">;

interface Parsed { run: Draft; duplicateOf: string | null; similarTo: string | null }

function toBase64(buf: ArrayBuffer): string {
  let bin = "";
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function RunNewPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const settings = useSettings();
  const plans = useRunPlans() ?? [];
  const runs = useRuns() ?? [];
  const [mode, setMode] = useState<"file" | "manual">("file");
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [planId, setPlanId] = useState<string | null | undefined>(undefined); // undefined: not chosen, use the proposal
  const fileInput = useRef<HTMLInputElement>(null);

  // Manual form
  const preset = plans.find((p) => p.id === params.get("plan"));
  const [date, setDate] = useState(() => preset?.date ?? todayLocal(settings.timeZone));
  const [time, setTime] = useState("07:00");
  const [km, setKm] = useState("");
  const [clock, setClock] = useState("");
  const [avg, setAvg] = useState("");
  const [max, setMax] = useState("");
  const [notes, setNotes] = useState("");

  const manual = useMemo<{ run?: Draft; problem?: string }>(() => {
    const dist = Number(km.replace(",", ".")) * 1000;
    const secs = parseClock(clock);
    if (!(dist >= 1)) return { problem: "Enter the distance in kilometres." };
    if (!secs) return { problem: "Enter the time like 38:10 or 1:05:30." };
    const a = avg ? Number(avg) : undefined, m = max ? Number(max) : undefined;
    if ((a !== undefined && !(a >= 30 && a <= 250)) || (m !== undefined && !(m >= 30 && m <= 250))) return { problem: "Heart rates are between 30 and 250 bpm." };
    if (a && m && a > m) return { problem: "Average heart rate cannot be above the maximum." };
    return { run: { startedAt: zonedToUtc(date, time, settings.timeZone), distanceM: Math.round(dist), movingS: secs, source: "manual", ...(a ? { avgHr: a } : {}), ...(m ? { maxHr: m } : {}), ...(notes.trim() ? { notes: notes.trim() } : {}) } };
  }, [km, clock, avg, max, notes, date, time, settings.timeZone]);

  const draft = mode === "file" ? parsed?.run : manual.run;
  const linked = useMemo(() => new Set(runs.filter((r) => r.planId).map((r) => r.planId!)), [runs]);
  const proposal = draft ? proposePlan(draft, plans, linked, settings.timeZone) : null;
  const chosen = planId === undefined ? proposal?.planId ?? (preset && draft && localDate(draft.startedAt, settings.timeZone) === preset.date ? preset.id : null) : planId;
  const duplicate = mode === "file" && parsed?.duplicateOf !== null && parsed?.duplicateOf !== undefined;

  async function onFile(file: File | undefined) {
    setError(""); setParsed(null); setPlanId(undefined);
    if (!file) return;
    if (file.size > MAX_BYTES) return setError("This file is larger than 5 MB, which is too big for a run file.");
    if (getSyncStatus().state === "local" || getSyncStatus().state === "offline") return setError("Reading a file needs the server. Connect to it, or enter the run by hand.");
    setBusy(true);
    try {
      const r = await fetch("/api/runs/parse", {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, data: toBase64(await file.arrayBuffer()) }),
      });
      if (!r.ok) {
        const detail = (await r.json().catch(() => ({}))) as { detail?: unknown };
        return setError(typeof detail.detail === "string" ? detail.detail : "The file could not be read.");
      }
      const body = (await r.json()) as { run: Draft; duplicateOf: string | null; similarTo: string | null };
      const local = body.run.externalId ? await runFromFile(body.run.externalId) : undefined;
      setParsed({ run: body.run, duplicateOf: body.duplicateOf ?? local?.id ?? null, similarTo: body.similarTo });
    } catch {
      setError("The server could not be reached. Try again, or enter the run by hand.");
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function save() {
    if (!draft) return;
    const run: Run = { ...draft, id: newId(), updatedAt: nowIso(), ...(chosen ? { planId: chosen } : {}) };
    if ((await putRun(run)) === "duplicate") return setError("A run from this file is already saved.");
    navigate(`/run/${run.id}`, { replace: true });
  }

  const choices = draft ? linkChoices(draft, plans, settings.timeZone) : plans;
  const back = <IconButton icon={ChevronLeft} label="Back" onClick={() => navigate(-1)} />;

  return (
    <Page tabs={false}>
      <TopBar start={back} />
      <LargeTitle>Add a run</LargeTitle>
      <Segmented<"file" | "manual"> label="How to add" value={mode} onChange={(m) => { setMode(m); setError(""); setPlanId(undefined); }}
        options={[{ value: "file", label: "From a file" }, { value: "manual", label: "By hand" }]} />
      <div className={s.gap} />

      {mode === "file" && (
        <>
          <input ref={fileInput} id="run-file" type="file" className={s.file} accept=".fit,.gpx,.tcx" aria-label="Run file" onChange={(e) => onFile(e.target.files?.[0])} />
          <Button block variant="tinted" icon={FileUp} disabled={busy} onClick={() => fileInput.current?.click()}>{busy ? "Reading…" : parsed ? "Choose another file" : "Choose a FIT, GPX or TCX file"}</Button>
          <p className={s.privacy}>Export the run from your watch app and pick the file here. The server reads it and keeps only the summary and laps. The route and GPS points are thrown away, and the file is not saved.</p>
          {error && <p className={s.error} role="alert">{error}</p>}
          {parsed && (
            <>
              <SectionHeader>Found in the file</SectionHeader>
              <div className={s.card} data-testid="found">
                <dl className={s.found}>
                  <dt>Date</dt><dd>{formatPlanDate(localDate(parsed.run.startedAt, settings.timeZone))}, {new Date(parsed.run.startedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: settings.timeZone || "Europe/Budapest" })}</dd>
                  <dt>Distance</dt><dd>{formatDistance(parsed.run.distanceM)}</dd>
                  <dt>Time</dt><dd>{runTime(parsed.run) ? `${formatClockS(runTime(parsed.run)!)}${parsed.run.distanceM ? ` · ${formatPace(runTime(parsed.run)! / (parsed.run.distanceM / 1000))}/km` : ""}` : "–"}</dd>
                  <dt>Average heart rate</dt><dd>{parsed.run.avgHr ? `${parsed.run.avgHr} bpm` : "–"}</dd>
                  <dt>Laps</dt><dd>{parsed.run.laps?.length ?? 0}</dd>
                  <dt>Format</dt><dd>{parsed.run.source.toUpperCase()}</dd>
                </dl>
              </div>
              {duplicate && <p className={s.warn} role="alert">This file was already imported. It is not saved a second time.</p>}
              {!duplicate && parsed.similarTo && <p className={s.warn}>A run at the same time and distance is already saved (maybe exported from another app). Save only if it is a different run.</p>}
            </>
          )}
        </>
      )}

      {mode === "manual" && (
        <>
          <div className={s.fieldRow}>
            <div className={s.field}><label className={s.label} htmlFor="run-date">Date</label><TextInput id="run-date" type="date" value={date} onChange={(e) => { setDate(e.target.value); setPlanId(undefined); }} /></div>
            <div className={s.field}><label className={s.label} htmlFor="run-time">Start time</label><TextInput id="run-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} /></div>
          </div>
          <div className={s.fieldRow}>
            <div className={s.field}><label className={s.label} htmlFor="run-km">Distance (km)</label><TextInput id="run-km" inputMode="decimal" placeholder="6.2" value={km} onChange={(e) => setKm(e.target.value)} /></div>
            <div className={s.field}><label className={s.label} htmlFor="run-clock">Time</label><TextInput id="run-clock" inputMode="numeric" placeholder="38:10" value={clock} onChange={(e) => setClock(e.target.value)} /></div>
          </div>
          <div className={s.fieldRow}>
            <div className={s.field}><label className={s.label} htmlFor="run-avg">Average heart rate</label><TextInput id="run-avg" inputMode="numeric" placeholder="Optional" value={avg} onChange={(e) => setAvg(e.target.value)} /></div>
            <div className={s.field}><label className={s.label} htmlFor="run-max">Max heart rate</label><TextInput id="run-max" inputMode="numeric" placeholder="Optional" value={max} onChange={(e) => setMax(e.target.value)} /></div>
          </div>
          <div className={s.field}><label className={s.label} htmlFor="run-notes">Notes</label><TextArea id="run-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
          {(km || clock) && manual.problem && <p className={s.error} role="alert">{manual.problem}</p>}
        </>
      )}

      {draft && !duplicate && (
        <>
          <SectionHeader>Plan</SectionHeader>
          <div className={s.field}>
            <select aria-label="Plan for this run" className={s.select} value={chosen ?? ""} onChange={(e) => setPlanId(e.target.value || null)}>
              <option value="">No plan (unplanned run)</option>
              {choices.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.date ? formatPlanDate(p.date) : "template"}{p.id === proposal?.planId ? " · suggested" : ""}</option>)}
            </select>
            <p className={s.hint}>
              {proposal ? "Suggested because it is planned for the day of the run and is not done yet. Change it if it is wrong." : "No plan is planned for that day, so this is saved as an unplanned run. You can link it later."}
            </p>
          </div>
          {error && mode === "manual" && <p className={s.error} role="alert">{error}</p>}
          <Button block onClick={save}>Save run</Button>
        </>
      )}
    </Page>
  );
}
