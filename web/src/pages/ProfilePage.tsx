import { Calculator, Cloud, CloudOff, Download, Dumbbell, FileSpreadsheet, LayoutList, LogOut, Palette, RefreshCw, Settings as SettingsIcon, Sparkles, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useCategoryNames, useExercises, useWorkouts } from "../app/hooks";
import { useSettings } from "../app/settings";
import { clearAll, exportFile, importFile, isExportFile, loadDemo } from "../data/repo";
import { logout, sync, useSyncStatus } from "../data/sync";
import { downloadCsv } from "../domain/csv";
import { LargeTitle, List, ListRow, Page, SectionHeader, TopBar } from "../ui/layout";
import { ConfirmDialog } from "../ui/overlays";
import { TabBar } from "../ui/TabBar";

function ago(iso?: string) {
  if (!iso) return "never";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function ProfilePage() {
  const [message, setMessage] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"clear" | "logout" | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const sync$ = useSyncStatus();
  const workouts = useWorkouts() ?? [];
  const exercises = useExercises();
  const categoryNames = useCategoryNames();
  const { unit } = useSettings();
  const server = sync$.state !== "local" && sync$.state !== "checking";

  async function onFile(file: File) {
    try {
      const data = JSON.parse(await file.text());
      if (!isExportFile(data)) throw new Error("This is not a personal-os training export.");
      const r = await importFile(data);
      setMessage(`Imported ${r.workouts} workouts, ${r.exercises} exercises and ${r.routines} routines.`);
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

  const syncText = {
    checking: "Checking…", local: "This device only", signedOut: "Signed out", idle: `Synced ${ago(sync$.lastSync)}`,
    syncing: "Syncing…", error: `Sync failed: ${sync$.error ?? ""}`, offline: "Offline – changes are kept on this device",
  }[sync$.state];

  return (
    <Page>
      <TopBar />
      <LargeTitle>Profile</LargeTitle>

      <SectionHeader>Account</SectionHeader>
      <List>
        <ListRow label={server ? sync$.user ?? "Account" : "No server"} sub={syncText + (sync$.pending ? ` · ${sync$.pending} change${sync$.pending > 1 ? "s" : ""} to send` : "")}
          icon={server ? Cloud : CloudOff} />
        {server && <ListRow label="Sync now" icon={RefreshCw} onClick={() => sync()} />}
        {server && <ListRow label="Sign out" sub="Removes the data from this device; it stays on the server" icon={LogOut} onClick={() => setConfirm("logout")} />}
      </List>
      {!server && <SectionHeader>Data is synced automatically once the app runs on your server and you sign in.</SectionHeader>}

      <SectionHeader>Library</SectionHeader>
      <List>
        <ListRow label="Edit exercises" icon={Dumbbell} chevron onClick={() => navigate("/exercises")} />
        <ListRow label="Edit categories" icon={LayoutList} chevron onClick={() => navigate("/categories")} />
      </List>

      <SectionHeader>App</SectionHeader>
      <List>
        <ListRow label="Settings" sub={`Units: ${unit}, rest timer, theme`} icon={SettingsIcon} chevron onClick={() => navigate("/settings")} />
        <ListRow label="Calculators" sub="One-rep max, plates, warm-up" icon={Calculator} chevron onClick={() => navigate("/tools")} />
      </List>

      <SectionHeader>Data</SectionHeader>
      <List>
        <ListRow label="Export data (JSON)" sub="Everything: workouts, routines, exercises, settings" icon={Download} onClick={download} />
        <ListRow label="Export workouts (CSV)" sub="One row per set, opens in a spreadsheet" icon={FileSpreadsheet} onClick={() => downloadCsv(workouts, exercises, categoryNames, unit)} />
        <ListRow label="Import data" sub="A JSON file from `pos export` or this app" icon={Upload} onClick={() => fileInput.current?.click()} />
        {!server && <ListRow label="Load demo data" sub="Made-up workouts for trying things out" icon={Sparkles} onClick={async () => { await loadDemo(); setMessage("Demo data loaded."); }} />}
        <ListRow label="Delete all data on this device" icon={Trash2} danger onClick={() => setConfirm("clear")} />
      </List>
      {message && <SectionHeader>{message}</SectionHeader>}
      <input ref={fileInput} type="file" accept="application/json,.json" hidden
        onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ""; }} />

      <SectionHeader>About</SectionHeader>
      <List>
        <ListRow label="Design system" icon={Palette} chevron onClick={() => navigate("/design")} />
      </List>

      {confirm === "clear" && (
        <ConfirmDialog
          message={server ? "Delete all data on this device? The server copy is kept and downloads again on the next sync." : "Delete all workouts, routines and exercises on this device? Export first if you need a copy."}
          confirmLabel="Delete all" onCancel={() => setConfirm(null)}
          onConfirm={async () => { await clearAll(); setConfirm(null); setMessage("All data on this device was deleted."); if (server) sync(); }} />
      )}
      {confirm === "logout" && (
        <ConfirmDialog
          message={sync$.pending ? `${sync$.pending} change(s) have not reached the server yet and will be lost. Sign out anyway?` : "Sign out? Your data stays on the server."}
          confirmLabel="Sign out" onCancel={() => setConfirm(null)} onConfirm={async () => { setConfirm(null); await logout(); }} />
      )}
      <TabBar />
    </Page>
  );
}
