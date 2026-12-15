import { describe, expect, it } from "vitest";
import { applyKey, parseValue } from "../src/domain/keypad";

describe("keypad", () => {
  it("replaces the value on the first key, then appends", () => {
    let v = applyKey("80", "8", true, true);
    expect(v).toBe("8");
    v = applyKey(v, "2", false, true);
    v = applyKey(v, ".", false, true);
    v = applyKey(v, "5", false, true);
    expect(v).toBe("82.5");
  });
  it("blocks a second decimal point, decimals for reps, and too many digits", () => {
    expect(applyKey("82.5", ".", false, true)).toBe("82.5");
    expect(applyKey("8", ".", false, false)).toBe("8");
    expect(applyKey("82.25", "1", false, true)).toBe("82.25");
    expect(applyKey("1000", "1", false, true)).toBe("1000");
  });
  it("backspace edits instead of replacing", () => {
    expect(applyKey("82.5", "back", true, true)).toBe("82.");
  });
  it("starts a decimal with a leading zero and drops a lone zero", () => {
    expect(applyKey("", ".", false, true)).toBe("0.");
    expect(applyKey("0", "5", false, true)).toBe("5");
  });
  it("parses values", () => {
    expect(parseValue("")).toBeNull();
    expect(parseValue("82.")).toBe(82);
    expect(parseValue("82.5")).toBe(82.5);
  });
});
