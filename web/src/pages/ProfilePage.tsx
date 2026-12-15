import { Download, Palette, Sparkles, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTheme, type ThemeChoice } from "../app/theme";
import { demoData } from "../data/demo";
import { clearAll, exportFile, importFile, isExportFile } from "../data/repo";
import { Segmented } from "../ui/controls";
import { LargeTitle, List, ListRow, Page, SectionHeader, TopBar } from "../ui/layout";
import { ConfirmDialog } from "../ui/overlays";
import { TabBar } from "../ui/TabBar";

export function ProfilePage() {
  const [theme, setTheme] = useTheme();
  const [message, setMessage] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  async function onFile(file: File) {
    try {
      const data = JSON.parse(await file.text());
      if (!isExportFile(data)) throw new Error("This is not a personal-os training export.");
      const r = await importFile(data);
      setMessage(`Imported ${r.workouts} workouts and ${r.exercises} exercises.`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Import failed.");
    }
  }

  async function download() {
    const blob = new Blob([JSON.stringify(await exportFile(), null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `training-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <Page>
      <TopBar />
      <LargeTitle>Profile</LargeTitle>

      <SectionHeader>Appearance</SectionHeader>
      <Segmented<ThemeChoice> label="Theme" value={theme} onChange={setTheme}
        options={[{ value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]} />

      <SectionHeader>Data</SectionHeader>
      <List>
        <ListRow label="Import data" sub="A JSON file from `pos export` or this app" icon={Upload} onClick={() => fileInput.current?.click()} />
        <ListRow label="Export data" sub="Everything on this device, as JSON" icon={Download} onClick={download} />
        <ListRow label="Load demo data" sub="Made-up workouts for trying things out" icon={Sparkles} onClick={async () => { await importFile(demoData()); setMessage("Demo data loaded."); }} />
        <ListRow label="Delete all data on this device" icon={Trash2} danger onClick={() => setConfirmClear(true)} />
      </List>
      {message && <SectionHeader>{message}</SectionHeader>}
      <input ref={fileInput} type="file" accept="application/json,.json" hidden
        onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ""; }} />

      <SectionHeader>About</SectionHeader>
      <List>
        <ListRow label="Design system" icon={Palette} chevron onClick={() => navigate("/design")} />
      </List>

      {confirmClear && (
        <ConfirmDialog message="Delete all workouts and exercises on this device? Export first if you need a copy." confirmLabel="Delete all"
          onCancel={() => setConfirmClear(false)}
          onConfirm={async () => { await clearAll(); setConfirmClear(false); setMessage("All data on this device was deleted."); }} />
      )}
      <TabBar />
    </Page>
  );
}
