// Weights are stored in kg; the display unit is a setting.
import type { WeightUnit } from "../data/types";

export const LB_PER_KG = 2.20462262;

/** kg → number shown to the user, rounded to what a plate setup can load. */
export function toDisplay(kg: number, unit: WeightUnit): number {
  if (unit === "kg") return Math.round(kg * 100) / 100;
  return Math.round(kg * LB_PER_KG * 10) / 10;
}

/** Number typed by the user → kg. */
export function fromDisplay(value: number, unit: WeightUnit): number {
  if (unit === "kg") return value;
  return Math.round((value / LB_PER_KG) * 1000) / 1000;
}

export function formatNumber(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "";
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

/** "82.5" in the chosen unit, or "" when empty. */
export function formatWeightIn(kg: number | null | undefined, unit: WeightUnit): string {
  if (kg === null || kg === undefined) return "";
  return formatNumber(toDisplay(kg, unit));
}

/** Big numbers for volume: 12 340 kg → "12.3 t" style is avoided; plain grouping instead. */
export function formatMass(kg: number, unit: WeightUnit): string {
  const v = Math.round(toDisplay(kg, unit));
  return `${v.toLocaleString("en-GB")} ${unit}`;
}

/** Seconds → "1:05" or "1:02:05". */
export function formatDurationS(s: number | null | undefined): string {
  if (s === null || s === undefined) return "";
  const t = Math.round(s);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** Keypad text for a duration is minutes with decimals ("1.5" = 1:30). */
export const durationToText = (s: number | null | undefined) => (s === null || s === undefined ? "" : formatNumber(Math.round((s / 60) * 100) / 100));
export const textToDuration = (minutes: number | null) => (minutes === null ? null : Math.round(minutes * 60));

/** Distances are typed and shown in km. */
export const distanceToText = (m: number | null | undefined) => (m === null || m === undefined ? "" : formatNumber(Math.round(m) / 1000));
export const textToDistance = (km: number | null) => (km === null ? null : Math.round(km * 1000));
