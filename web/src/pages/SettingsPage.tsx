import { ChevronLeft } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useSettings } from "../app/settings";
import { useTheme, type ThemeChoice } from "../app/theme";
import { saveSettings } from "../data/repo";
import type { WeightUnit } from "../data/types";
import { formatClock } from "../domain/format";
import { DEFAULT_TZ, isValidTimeZone } from "../domain/running";
import { IconButton, LiveInput, Segmented, Stepper } from "../ui/controls";
import s from "./settings.module.css";
import { LargeTitle, List, ListRow, Page, SectionHeader, TopBar } from "../ui/layout";

export function SettingsPage() {
  const navigate = useNavigate();
  const settings = useSettings();
  const [theme, setTheme] = useTheme();
  const [tzProblem, setTzProblem] = useState(false);
  const hr = (key: "maxHr" | "thresholdHr") => (v: string) => {
    const n = Number(v);
    if (v.trim() === "") saveSettings({ [key]: undefined });
    else if (n >= 100 && n <= 250) saveSettings({ [key]: Math.round(n) });
  };
  return (
    <Page tabs={false}>
      <TopBar start={<IconButton icon={ChevronLeft} label="Back" onClick={() => navigate(-1)} />} />
      <LargeTitle>Settings</LargeTitle>

      <SectionHeader>Weight unit</SectionHeader>
      <Segmented<WeightUnit> label="Weight unit" value={settings.unit} onChange={(unit) => saveSettings({ unit })}
        options={[{ value: "kg", label: "Kilograms (kg)" }, { value: "lb", label: "Pounds (lb)" }]} />
      <SectionHeader>Data is always stored in kg; this only changes what you see and type.</SectionHeader>

      {settings.unit === "kg" && (
        <>
          <SectionHeader>Weight keypad step</SectionHeader>
          <Segmented label="Weight step" value={String(settings.weightStepKg)} onChange={(v) => saveSettings({ weightStepKg: Number(v) })}
            options={["1", "1.25", "2.5", "5"].map((v) => ({ value: v, label: `${v} kg` }))} />
        </>
      )}

      <SectionHeader>Rest timer</SectionHeader>
      <List>
        <ListRow label="Default rest" end={
          <Stepper label="Rest time" value={settings.restSeconds / 15} min={1} max={40} format={(v) => formatClock(v * 15)} onChange={(v) => saveSettings({ restSeconds: v * 15 })} />
        } />
        <ListRow label="Start automatically" sub="When you finish entering a set" value={settings.autoRest ? "On" : "Off"}
          onClick={() => saveSettings({ autoRest: !settings.autoRest })} />
      </List>

      <SectionHeader>Running</SectionHeader>
      <List>
        <ListRow label="Max heart rate" sub="Optional. Turns heart-rate zones into bpm" end={
          <LiveInput className={s.number} aria-label="Max heart rate" inputMode="numeric" placeholder="bpm" value={settings.maxHr ? String(settings.maxHr) : ""} onCommit={hr("maxHr")} />} />
        <ListRow label="Threshold heart rate" sub="Optional. Used for zones when no max is set" end={
          <LiveInput className={s.number} aria-label="Threshold heart rate" inputMode="numeric" placeholder="bpm" value={settings.thresholdHr ? String(settings.thresholdHr) : ""} onCommit={hr("thresholdHr")} />} />
        <ListRow label="Time zone" sub="Planned dates and matching use this zone" end={
          <LiveInput className={s.number} aria-label="Time zone" placeholder={DEFAULT_TZ} value={settings.timeZone ?? ""}
            onCommit={(v) => { const ok = v.trim() === "" || isValidTimeZone(v.trim()); setTzProblem(!ok); if (ok) saveSettings({ timeZone: v.trim() || undefined }); }} />} />
      </List>
      <SectionHeader>{tzProblem ? "That is not a time zone name. Use one like Europe/Budapest." : `Zones: five bands of your max heart rate (50-60-70-80-90-100 %), or of your threshold if only that is set. Default time zone ${DEFAULT_TZ}.`}</SectionHeader>

      <SectionHeader>Appearance</SectionHeader>
      <Segmented<ThemeChoice> label="Theme" value={theme} onChange={setTheme}
        options={[{ value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]} />
      <SectionHeader>Theme is saved on this device only.</SectionHeader>
    </Page>
  );
}
