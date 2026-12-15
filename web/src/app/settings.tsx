import { useLiveQuery } from "dexie-react-hooks";
import { db } from "../data/db";
import { DEFAULT_SETTINGS, type Settings } from "../data/types";

/** Current settings, live. Defaults until the first read finishes. */
export function useSettings(): Settings {
  const m = useLiveQuery(() => db.meta.get("settings"), []);
  return { ...DEFAULT_SETTINGS, ...(m?.value as Partial<Settings> | undefined) };
}
