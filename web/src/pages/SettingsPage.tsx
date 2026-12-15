import { ChevronLeft } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useSettings } from "../app/settings";
import { useTheme, type ThemeChoice } from "../app/theme";
import { saveSettings } from "../data/repo";
import type { WeightUnit } from "../data/types";
import { formatClock } from "../domain/format";
import { IconButton, Segmented, Stepper } from "../ui/controls";
import { LargeTitle, List, ListRow, Page, SectionHeader, TopBar } from "../ui/layout";

export function SettingsPage() {
  const navigate = useNavigate();
  const settings = useSettings();
  const [theme, setTheme] = useTheme();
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

      <SectionHeader>Appearance</SectionHeader>
      <Segmented<ThemeChoice> label="Theme" value={theme} onChange={setTheme}
        options={[{ value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]} />
      <SectionHeader>Theme is saved on this device only.</SectionHeader>
    </Page>
  );
}
