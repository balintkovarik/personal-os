// Typing on the custom number keypad. The first key after focusing a field replaces its value.
export type Key = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "." | "back";

export function applyKey(current: string, key: Key, replace: boolean, allowDecimal: boolean): string {
  let value = replace && key !== "back" ? "" : current;
  if (key === "back") return value.slice(0, -1);
  if (key === ".") {
    if (!allowDecimal || value.includes(".")) return value;
    return (value || "0") + ".";
  }
  if (value === "0") value = "";
  const next = value + key;
  const [whole, frac = ""] = next.split(".");
  if (whole.length > 4 || frac.length > 2) return value;
  return next;
}

export function parseValue(text: string): number | null {
  if (text === "" || text === ".") return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}
