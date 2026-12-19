// Two-way sync with the server (personal_os.api). The device works offline; every local write is
// queued in `pending` by repo.ts. A sync sends the queue and receives everything changed on the
// server since the last cursor. The server keeps the newer version of a record (by updatedAt).
import { useSyncExternalStore } from "react";
import { db, type Pending, type TrainingDB } from "./db";
import { normalizeExercise } from "./repo";
import { DEFAULT_SETTINGS, type RecordKind } from "./types";

export type SyncState = "checking" | "local" | "signedOut" | "idle" | "syncing" | "error" | "offline";

export interface SyncStatus {
  state: SyncState;
  user?: string;
  lastSync?: string;
  error?: string;
  pending: number;
}

/** One record as it travels over the wire. `data` is absent for deletions. */
export interface Change {
  kind: RecordKind;
  id: string;
  deleted: boolean;
  data?: unknown;
}

let status: SyncStatus = { state: "checking", pending: 0 };
const listeners = new Set<() => void>();
function set(patch: Partial<SyncStatus>) {
  status = { ...status, ...patch };
  listeners.forEach((l) => l());
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => status);
}

export const getSyncStatus = () => status;

const API = "/api";

async function api(path: string, init?: RequestInit): Promise<Response> {
  return fetch(API + path, { credentials: "same-origin", headers: { "Content-Type": "application/json" }, ...init });
}

/**
 * Find out whether a server is there and whether we are signed in.
 * No server (plain static hosting or `npm run dev` without the API) means local-only mode.
 */
export async function checkServer(): Promise<SyncState> {
  try {
    const r = await api("/auth/me");
    if (r.status === 401) { set({ state: "signedOut", user: undefined }); return "signedOut"; }
    const type = r.headers.get("content-type") ?? "";
    if (!r.ok || !type.includes("application/json")) { set({ state: "local" }); return "local"; }
    const me = await r.json();
    set({ state: "idle", user: me.username, lastSync: (await db.meta.get("lastSync"))?.value as string | undefined });
    return "idle";
  } catch {
    // Network error: a known server is offline; otherwise there is none.
    const known = await db.meta.get("serverKnown");
    set({ state: known ? "offline" : "local" });
    return known ? "offline" : "local";
  }
}

export async function login(username: string, password: string): Promise<string | null> {
  const r = await api("/auth/login", { method: "POST", body: JSON.stringify({ username, password }) });
  if (r.status === 429) return "Too many attempts. Wait a minute and try again.";
  if (!r.ok) return "Wrong username or password.";
  await db.meta.put({ key: "serverKnown", value: true });
  await checkServer();
  await sync();
  return null;
}

/** Sign out and remove the training data from this device (it stays on the server). */
export async function logout() {
  await api("/auth/logout", { method: "POST" }).catch(() => undefined);
  const { clearAll } = await import("./repo");
  await clearAll();
  await db.meta.put({ key: "serverKnown", value: true });
  set({ state: "signedOut", user: undefined, lastSync: undefined, pending: 0 });
}

async function readRecord(database: TrainingDB, p: Pending): Promise<Change> {
  if (p.deleted) return { kind: p.kind, id: p.id, deleted: true };
  let data: unknown;
  switch (p.kind) {
    case "exercise": data = await database.exercises.get(p.id); break;
    case "workout": data = await database.workouts.get(p.id); break;
    case "category": data = await database.categories.get(p.id); break;
    case "routine": data = await database.routines.get(p.id); break;
    case "runPlan": data = await database.runPlans.get(p.id); break;
    case "run": data = await database.runs.get(p.id); break;
    case "settings": data = { ...DEFAULT_SETTINGS, ...((await database.meta.get("settings"))?.value as object) }; break;
  }
  return data ? { kind: p.kind, id: p.id, deleted: false, data } : { kind: p.kind, id: p.id, deleted: true };
}

// Order matters on the server: categories and exercises before the workouts that use them.
const ORDER: RecordKind[] = ["settings", "category", "exercise", "routine", "runPlan", "workout", "run"];

/** Apply changes from the server; records with newer unsent local edits are left alone. */
export async function applyChanges(changes: Change[], skip: Set<string>, database: TrainingDB = db) {
  await database.transaction("rw", [database.exercises, database.workouts, database.categories, database.routines, database.runPlans, database.runs, database.meta], async () => {
    for (const c of changes) {
      if (skip.has(`${c.kind}:${c.id}`)) continue;
      const table = c.kind === "exercise" ? database.exercises : c.kind === "workout" ? database.workouts
        : c.kind === "category" ? database.categories : c.kind === "routine" ? database.routines
        : c.kind === "runPlan" ? database.runPlans : c.kind === "run" ? database.runs : null;
      if (c.kind === "settings") {
        if (!c.deleted) await database.meta.put({ key: "settings", value: c.data });
        continue;
      }
      if (!table) continue;
      if (c.deleted) await table.delete(c.id);
      else if (c.kind === "exercise") await database.exercises.put(normalizeExercise(c.data as never));
      else await (table as typeof database.workouts).put(c.data as never);
    }
  });
}

let running: Promise<void> | null = null;

/** Send queued changes and receive the server's. Safe to call often; runs one at a time. */
export function sync(database: TrainingDB = db): Promise<void> {
  if (status.state === "local" || status.state === "signedOut" || status.state === "checking") return Promise.resolve();
  running ??= doSync(database).finally(() => { running = null; });
  return running;
}

async function doSync(database: TrainingDB) {
  set({ state: "syncing", error: undefined });
  try {
    const queue = await database.pending.toArray();
    const sent = new Map(queue.map((p) => [p.key, p.at]));
    const changes = await Promise.all(queue.map((p) => readRecord(database, p)));
    changes.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
    const since = ((await database.meta.get("cursor"))?.value as number | undefined) ?? 0;
    const r = await api("/sync", { method: "POST", body: JSON.stringify({ since, changes }) });
    if (r.status === 401) { set({ state: "signedOut", user: undefined }); return; }
    if (!r.ok) throw new Error(`Server answered ${r.status}`);
    const body = (await r.json()) as { cursor: number; changes: Change[]; problems?: { kind: RecordKind; id: string; code?: string }[] };

    // Records edited again while the request was running stay queued and are not overwritten.
    const after = await database.pending.toArray();
    const changedSince = new Set(after.filter((p) => sent.get(p.key) !== p.at).map((p) => p.key));
    await applyChanges(body.changes, changedSince, database);
    // A run from a file the server already has under another id: drop the local copy, the server's is already here.
    for (const p of body.problems ?? []) {
      if (p.kind === "run" && p.code === "duplicate" && !changedSince.has(`run:${p.id}`)) await database.runs.delete(p.id);
    }
    await database.transaction("rw", database.pending, database.meta, async () => {
      for (const p of after) if (sent.get(p.key) === p.at) await database.pending.delete(p.key);
      await database.meta.put({ key: "cursor", value: body.cursor });
      await database.meta.put({ key: "lastSync", value: new Date().toISOString() });
    });
    set({ state: "idle", lastSync: new Date().toISOString(), pending: await database.pending.count() });
  } catch (e) {
    const offline = e instanceof TypeError;
    set({ state: offline ? "offline" : "error", error: offline ? undefined : e instanceof Error ? e.message : String(e) });
  }
}

/** Start the background loop: on start, every minute, when back online or visible, and soon after local edits. */
export function startSync(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => { clearTimeout(timer); timer = setTimeout(() => sync(), 2000); };
  const kick = () => { checkServer().then((s) => { if (s === "idle") sync(); }); };
  kick();
  const interval = setInterval(() => sync(), 60000);
  const onVisible = () => { if (document.visibilityState === "visible") kick(); };
  window.addEventListener("online", kick);
  document.addEventListener("visibilitychange", onVisible);
  // Hooks run inside the writing transaction: do the work after it.
  const hook = () => { setTimeout(() => db.pending.count().then((n) => set({ pending: n }))); soon(); };
  db.pending.hook("creating", hook);
  db.pending.hook("updating", hook);
  return () => {
    clearInterval(interval);
    clearTimeout(timer);
    window.removeEventListener("online", kick);
    document.removeEventListener("visibilitychange", onVisible);
    db.pending.hook("creating").unsubscribe(hook);
    db.pending.hook("updating").unsubscribe(hook);
  };
}
