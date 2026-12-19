import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { TrainingDB } from "../src/data/db";
import { demoData } from "../src/data/demo";
import { clearAll, deleteRunPlan, exportFile, importFile, linkRun, putRun, putRunPlan, runFromFile } from "../src/data/repo";
import { applyChanges } from "../src/data/sync";
import type { PlanItem, PlanStep, Run, RunPlan } from "../src/data/types";
import * as r from "../src/domain/running";

const pace = (fastS: number, slowS = fastS) => ({ kind: "pace" as const, fastS, slowS });
const mk = (over: Partial<RunPlan> & { steps: PlanItem[] }): RunPlan => ({ id: "p", name: "Plan", kind: "easy", updatedAt: "2026-01-01T00:00:00.000Z", ...over });
const EASY = mk({ name: "Easy 6 km", date: "2026-03-03", steps: [{ type: "run", distanceM: 6000, target: pace(370, 390) }] });
const reps: PlanStep[] = [{ type: "run", distanceM: 400, target: pace(255, 265) }, { type: "recovery", durationS: 90 }];
const INTERVALS = mk({ id: "pi", name: "6 x 400", kind: "intervals", date: "2026-03-03", steps: [{ type: "warmup", durationS: 900 }, { repeat: 6, steps: reps }, { type: "cooldown", durationS: 600 }] });
const RUN: Run = { id: "r", startedAt: "2026-03-03T07:00:00Z", distanceM: 6000, movingS: 2280, source: "manual", updatedAt: "2026-03-03T09:00:00.000Z" };

describe("formatting", () => {
  it("describes plans the way the server does", () => {
    expect(INTERVALS.steps.map(r.describeItem)).toEqual(["15 min warm-up", "6 x [400 m run at 4:15-4:25/km; 1:30 recovery]", "10 min cool-down"]);
    expect(r.describeItem(EASY.steps[0])).toBe("6 km run at 6:10-6:30/km");
    expect(r.describeItem({ type: "run", distanceM: 60, target: { kind: "max" } })).toBe("60 m run at max effort");
    expect(r.describeItem({ type: "run", durationS: 480, target: { kind: "hr", zone: 4 } })).toBe("8 min run at HR zone 4");
  });
  it("parses and formats paces and clocks", () => {
    expect(r.parsePace("4:20")).toBe(260);
    expect(r.parsePace("4:20/km")).toBe(260);
    expect(r.parsePace("1:59")).toBeNull();
    expect(r.parsePace("20:01")).toBeNull();
    expect(r.parsePace("4:75")).toBeNull();
    expect(r.formatPace(375)).toBe("6:15");
    expect(r.parseClock("25:42")).toBe(1542);
    expect(r.parseClock("1:05:30")).toBe(3930);
    expect(r.parseClock("45")).toBe(2700);
    expect(r.parseClock("x")).toBeNull();
    expect(r.formatClockS(3930)).toBe("1:05:30");
    expect(r.formatDistance(10500)).toBe("10.5 km");
  });
});

describe("time zones", () => {
  it("turns a local date and time into UTC, including daylight saving", () => {
    expect(r.zonedToUtc("2026-03-03", "08:00", "Europe/Budapest")).toBe("2026-03-03T07:00:00.000Z");
    expect(r.zonedToUtc("2026-07-03", "08:00", "Europe/Budapest")).toBe("2026-07-03T06:00:00.000Z");
    expect(r.zonedToUtc("2026-03-03", "08:00", "UTC")).toBe("2026-03-03T08:00:00.000Z");
    expect(r.zonedToUtc("2026-03-04", "00:30", undefined)).toBe("2026-03-03T23:30:00.000Z");
    expect(r.isValidTimeZone("Europe/Budapest")).toBe(true);
    expect(r.isValidTimeZone("Nope/Zone")).toBe(false);
    expect(r.formatPlanDate("2026-03-03")).toBe("Tue 3 Mar");
  });
});

describe("plans", () => {
  it("totals use the middle of a pace range", () => {
    expect(r.plannedTotals(EASY.steps)).toEqual({ distanceM: 6000, durationS: 2280 });
    expect(r.plannedTotals(INTERVALS.steps)).toEqual({ distanceM: null, durationS: 2664 });
    expect(r.expand(INTERVALS.steps)).toHaveLength(14);
  });
  it("catches what the server would refuse", () => {
    expect(r.planProblems(EASY)).toEqual([]);
    expect(r.planProblems({ ...EASY, name: " " })).toHaveLength(1);
    expect(r.planProblems({ ...EASY, steps: [] })).toHaveLength(1);
    expect(r.planProblems({ ...EASY, steps: [{ type: "run", distanceM: 5000, target: pace(300, 280) }] })[0]).toMatch(/quicker/);
    expect(r.planProblems({ ...EASY, steps: [{ type: "run", distanceM: 5000, target: pace(100, 200) }] })[0]).toMatch(/2:00/);
    expect(r.planProblems({ ...EASY, steps: [{ repeat: 51, steps: [{ type: "run", durationS: 60 }] }] })[0]).toMatch(/repeat/);
    expect(r.planProblems({ ...EASY, steps: [{ type: "run" }] })[0]).toMatch(/length/);
  });
  it("duplicates as an undated template with a new id", () => {
    const c = r.duplicatePlan(EASY);
    expect(c.id).not.toBe(EASY.id);
    expect(c.date).toBeUndefined();
    expect(c.name).toBe("Easy 6 km (copy)");
  });
});

describe("plan vs actual", () => {
  it("judges an easy run on pace and distance", () => {
    expect(r.comparePlan(EASY, RUN).headline).toBe("on_target");
    expect(r.comparePlan(EASY, { ...RUN, movingS: 1980 }).headline).toBe("faster");
    expect(r.comparePlan(EASY, { ...RUN, movingS: 2700 }).headline).toBe("slower");
    const short = r.comparePlan(EASY, { ...RUN, distanceM: 4500, movingS: 1710 });
    expect(short.headline).toBe("shorter");
    expect(short.distance.diffPct).toBe(-25);
  });
  it("compares step by step when laps line up", () => {
    const laps = [{ distanceM: 2400, timeS: 900 }];
    for (let i = 0; i < 6; i++) laps.push({ distanceM: 400, timeS: i < 5 ? 104 : 120 }, { distanceM: 200, timeS: 90 });
    laps.push({ distanceM: 1600, timeS: 600 });
    const c = r.comparePlan(INTERVALS, { ...RUN, laps, distanceM: 6000, movingS: 2500 });
    expect(c.steps).toHaveLength(14);
    expect(c.steps![1].status).toBe("on_target");
    expect(c.steps![11].status).toBe("slower");
    expect(c.headline).toBe("slower");
    expect(r.comparePlan(INTERVALS, { ...RUN, laps: laps.slice(0, 5) }).steps).toBeNull();
  });
  it("turns heart-rate zones into bpm from max, then threshold", () => {
    const z2 = { kind: "hr" as const, zone: 2 };
    expect(r.hrBounds(z2, { maxHr: 190 })).toEqual([114, 133]);
    expect(r.hrBounds(z2, { thresholdHr: 170 })).toEqual([145, 153]);
    expect(r.hrBounds(z2, {})).toBeNull();
    const p = mk({ steps: [{ type: "run", distanceM: 6000, target: z2 }] });
    expect(r.comparePlan(p, { ...RUN, avgHr: 125 }, { maxHr: 190 }).hr.status).toBe("on_target");
    expect(r.comparePlan(p, { ...RUN, avgHr: 150 }, { maxHr: 190 }).hr.status).toBe("above");
    expect(r.comparePlan(p, { ...RUN, avgHr: 150 }).hr.status).toBe("unknown");
  });
});

describe("matching", () => {
  it("uses the local date in the app time zone", () => {
    const late = { ...RUN, startedAt: "2026-03-03T23:30:00Z" };
    expect(r.localDate(late.startedAt)).toBe("2026-03-04");
    expect(r.localDate(late.startedAt, "UTC")).toBe("2026-03-03");
    expect(r.localDate(late.startedAt, "Not/AZone")).toBe("2026-03-04");
    const plan = { ...EASY, date: "2026-03-04" };
    expect(r.proposePlan(late, [plan], new Set())?.planId).toBe("p");
    expect(r.proposePlan(late, [plan], new Set(), "UTC")).toBeNull();
  });
  it("prefers the nearest distance, skips completed plans and templates", () => {
    const short = { ...EASY, id: "short", steps: [{ type: "run" as const, distanceM: 4000, target: pace(370, 390) }] };
    const plans = [short, EASY, { ...EASY, id: "later", date: "2026-03-05" }];
    expect(r.proposePlan(RUN, plans, new Set())?.planId).toBe("p");
    expect(r.proposePlan(RUN, plans, new Set(["p"]))?.planId).toBe("short");
    expect(r.proposePlan(RUN, plans, new Set(["p", "short"]))).toBeNull();
    expect(r.proposePlan(RUN, [{ ...EASY, date: undefined }], new Set())).toBeNull();
  });
  it("lets the laps break the tie between a steady and a structured plan", () => {
    const laps = [{ distanceM: 1000, timeS: 360 }, ...Array.from({ length: 4 }, (_, i) => ({ distanceM: 400, timeS: i % 2 ? 130 : 100 }))];
    const run = { ...RUN, laps, distanceM: 4400 };
    expect(r.looksStructured(run)).toBe(true);
    const steady = { ...EASY, id: "steady", steps: [{ type: "run" as const, distanceM: 4400, target: pace(370, 390) }] };
    expect(r.proposePlan(run, [steady, INTERVALS], new Set())?.planId).toBe("pi");
    expect(r.looksStructured({ ...RUN, laps: laps.slice(0, 2) })).toBeUndefined();
  });
});

describe("storage", () => {
  let db: TrainingDB;
  beforeEach(async () => { db = new TrainingDB(`test-${Math.random()}`); await clearAll(db); });

  it("queues plans and runs for sync, and never queues demo data", async () => {
    await putRunPlan(EASY, db);
    await putRun({ ...RUN, id: "r1" }, db);
    expect((await db.pending.toArray()).map((p) => p.key).sort()).toEqual(["run:r1", "runPlan:p"]);
    await clearAll(db);
    await importFile(demoData(new Date("2026-12-15T12:00:00Z")), db, false);
    expect(await db.pending.count()).toBe(0);
    expect(await db.runPlans.count()).toBe(3);
    expect(await db.runs.count()).toBe(2);
    const out = await exportFile(db);
    expect(out.runPlans).toHaveLength(3);
    expect(out.runs).toHaveLength(2);
  });

  it("refuses to import the same file twice", async () => {
    expect(await putRun({ ...RUN, id: "a", externalId: "sha256:x", source: "fit" }, db)).toBe("saved");
    expect(await putRun({ ...RUN, id: "b", externalId: "sha256:x", source: "fit" }, db)).toBe("duplicate");
    expect(await putRun({ ...RUN, id: "a", externalId: "sha256:x", source: "fit", notes: "edited" }, db)).toBe("saved");
    expect(await db.runs.count()).toBe(1);
    expect((await runFromFile("sha256:x", db))?.id).toBe("a");
  });

  it("never replaces an existing link silently, and detaches on request", async () => {
    await putRun({ ...RUN, id: "a", planId: "p1" }, db);
    expect(await linkRun("a", "p2", false, db)).toBe("already-linked");
    expect((await db.runs.get("a"))?.planId).toBe("p1");
    expect(await linkRun("a", "p2", true, db)).toBe("linked");
    expect((await db.runs.get("a"))?.planId).toBe("p2");
    expect(await linkRun("a", null, false, db)).toBe("linked");
    expect((await db.runs.get("a"))?.planId).toBeUndefined();
  });

  it("deleting a plan keeps its runs as unplanned runs and leaves a tombstone", async () => {
    await putRunPlan(EASY, db);
    await putRun({ ...RUN, id: "a", planId: "p" }, db);
    await deleteRunPlan("p", db);
    expect(await db.runPlans.count()).toBe(0);
    expect((await db.runs.get("a"))?.planId).toBeUndefined();
    expect((await db.pending.get("runPlan:p"))?.deleted).toBe(true);
  });

  it("applies plans and runs that arrive from the server", async () => {
    await applyChanges([{ kind: "runPlan", id: "p", deleted: false, data: EASY }, { kind: "run", id: "r", deleted: false, data: RUN }], new Set(), db);
    expect(await db.runPlans.count()).toBe(1);
    expect(await db.runs.count()).toBe(1);
    await applyChanges([{ kind: "runPlan", id: "p", deleted: true }], new Set(), db);
    expect(await db.runPlans.count()).toBe(0);
  });
});
