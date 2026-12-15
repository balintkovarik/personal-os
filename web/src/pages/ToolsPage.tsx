import { ChevronLeft } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useSettings } from "../app/settings";
import { DEFAULT_PLATES, oneRepMax, platesPerSide, repMaxTable, warmupSets } from "../domain/calculators";
import { formatNumber, fromDisplay, toDisplay } from "../domain/units";
import { IconButton, Segmented, TextInput } from "../ui/controls";
import s from "./tools.module.css";
import { Card, LargeTitle, List, ListRow, Page, SectionHeader, TopBar } from "../ui/layout";

type Tool = "1rm" | "plates" | "warmup";

export function ToolsPage() {
  const navigate = useNavigate();
  const { unit } = useSettings();
  const [tool, setTool] = useState<Tool>("1rm");
  const [weight, setWeight] = useState("100");
  const [reps, setReps] = useState("5");
  const [bar, setBar] = useState(unit === "kg" ? "20" : "45");
  const w = fromDisplay(Number(weight.replace(",", ".")) || 0, unit);
  const b = fromDisplay(Number(bar.replace(",", ".")) || 0, unit);
  const show = (kg: number) => `${formatNumber(toDisplay(kg, unit))} ${unit}`;
  const plates = unit === "kg" ? DEFAULT_PLATES : [45, 35, 25, 10, 5, 2.5].map((p) => fromDisplay(p, "lb"));
  const num = (label: string, value: string, set: (v: string) => void) => (
    <ListRow label={label} end={<TextInput className={s.numField} inputMode="decimal" aria-label={label} value={value} onChange={(e) => set(e.target.value)} />} />
  );

  const est = oneRepMax(w, Number(reps) || 0);
  const load = platesPerSide(w, b, plates);

  return (
    <Page tabs={false}>
      <TopBar start={<IconButton icon={ChevronLeft} label="Back" onClick={() => navigate(-1)} />} />
      <LargeTitle>Calculators</LargeTitle>
      <Segmented<Tool> label="Calculator" value={tool} onChange={setTool}
        options={[{ value: "1rm", label: "1RM" }, { value: "plates", label: "Plates" }, { value: "warmup", label: "Warm-up" }]} />

      {tool === "1rm" && (
        <>
          <SectionHeader>Your set</SectionHeader>
          <List>
            {num(`Weight (${unit})`, weight, setWeight)}
            {num("Reps", reps, setReps)}
          </List>
          <SectionHeader>Estimated one-rep max (Epley)</SectionHeader>
          <Card><span className="num">{est ? show(est) : "Enter 1–15 reps"}</span></Card>
          {est && (
            <>
              <SectionHeader>Weight for each rep count</SectionHeader>
              <List>{repMaxTable(est).map((r) => <ListRow key={r.reps} label={`${r.reps} ${r.reps === 1 ? "rep" : "reps"}`} sub={`${r.pct}%`} value={show(r.weight)} />)}</List>
            </>
          )}
        </>
      )}

      {tool === "plates" && (
        <>
          <SectionHeader>Bar</SectionHeader>
          <List>
            {num(`Target weight (${unit})`, weight, setWeight)}
            {num(`Bar (${unit})`, bar, setBar)}
          </List>
          <SectionHeader>Each side</SectionHeader>
          <Card>
            <span className="num">{load.plates.length ? load.plates.map((p) => formatNumber(toDisplay(p, unit))).join(" + ") : "Bar only"}</span>
            {load.rest > 0 && <SectionHeader>{show(load.rest)} cannot be loaded with standard plates.</SectionHeader>}
          </Card>
        </>
      )}

      {tool === "warmup" && (
        <>
          <SectionHeader>Working set</SectionHeader>
          <List>
            {num(`Working weight (${unit})`, weight, setWeight)}
            {num(`Bar (${unit})`, bar, setBar)}
          </List>
          <SectionHeader>Warm-up sets</SectionHeader>
          <List>{warmupSets(w, b, unit === "kg" ? 2.5 : fromDisplay(5, "lb")).map((x, i) => <ListRow key={i} label={`Set ${i + 1}`} value={`${show(x.weight)} × ${x.reps}`} />)}</List>
        </>
      )}
    </Page>
  );
}
