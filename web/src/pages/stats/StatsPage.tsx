import { Download } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useCategories, useExercises, useWorkouts } from "../../app/hooks";
import { useSettings } from "../../app/settings";
import { downloadCsv } from "../../domain/csv";
import { formatShortDate } from "../../domain/format";
import { bodyweightSeries, movingAverage, startOfWeek, volumeByCategory, weekStreak, workoutsPerGroup, workoutVolume, type Grouping, type Point } from "../../domain/stats";
import { formatMass, formatNumber, formatWeightIn, toDisplay } from "../../domain/units";
import { BarChart, LineChart } from "../../ui/charts";
import { SearchField, Segmented } from "../../ui/controls";
import { LargeTitle, List, ListRow, Page, SectionHeader, TopBar } from "../../ui/layout";
import { TabBar } from "../../ui/TabBar";
import { tickFormat } from "../exercise/Insights";
import s from "./stats.module.css";

const PERIODS = [
  { id: "3m", label: "3M", days: 92, group: "week" as Grouping },
  { id: "6m", label: "6M", days: 183, group: "week" as Grouping },
  { id: "1y", label: "1Y", days: 366, group: "month" as Grouping },
  { id: "all", label: "All", days: Infinity, group: "month" as Grouping },
];

export function StatsPage() {
  const workouts = useWorkouts() ?? [];
  const exercises = useExercises();
  const categories = useCategories();
  const { unit } = useSettings();
  const navigate = useNavigate();
  const [period, setPeriod] = useState("6m");
  const [chart, setChart] = useState<"workouts" | "volume" | "bodyweight">("workouts");
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState<string | null>(null);

  const p = PERIODS.find((x) => x.id === period)!;
  const from = p.days === Infinity ? -Infinity : Date.now() - p.days * 86400000;
  const done = useMemo(() => workouts.filter((w) => w.endedAt), [workouts]);

  const now = Date.now();
  const thisWeek = done.filter((w) => Date.parse(w.startedAt) >= startOfWeek(now)).length;
  const yearStart = new Date(new Date().getFullYear(), 0, 1).getTime();
  const thisYear = done.filter((w) => Date.parse(w.startedAt) >= yearStart).length;
  const streak = weekStreak(done, now);

  const series: Point[] = useMemo(() => {
    if (chart === "workouts") return workoutsPerGroup(done, p.group, from);
    if (chart === "bodyweight") return bodyweightSeries(done, from);
    const byGroup = new Map<number, number>();
    for (const [t, row] of volumeByCategory(done, exercises, p.group, from)) byGroup.set(t, [...row.values()].reduce((a, b) => a + b, 0));
    return [...byGroup.entries()].map(([t, v]) => ({ t, v })).sort((a, b) => a.t - b.t);
  }, [chart, done, exercises, p.group, from]);

  const catTotals = useMemo(() => {
    const m = new Map<string, number>();
    for (const row of volumeByCategory(done, exercises, "year", from).values()) for (const [c, v] of row) m.set(c, (m.get(c) ?? 0) + v);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [done, exercises, from]);
  const maxCat = catTotals[0]?.[1] ?? 0;
  const catName = new Map(categories.map((c) => [c.id, c.name]));
  const totalVolume = useMemo(() => done.filter((w) => Date.parse(w.startedAt) >= from).reduce((a, w) => a + workoutVolume(w, exercises), 0), [done, exercises, from]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const counts = new Map<string, number>();
    for (const w of workouts) for (const b of w.blocks) counts.set(b.exerciseId, (counts.get(b.exerciseId) ?? 0) + 1);
    return [...exercises.values()]
      .filter((e) => (!q || e.name.toLowerCase().includes(q)) && (!cat || e.category === cat))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((e) => ({ e, n: counts.get(e.id) ?? 0 }));
  }, [exercises, workouts, query, cat]);

  const span = series.length > 1 ? series[series.length - 1].t - series[0].t : 0;
  const groupLabel = p.group === "week" ? "Week of " : "";
  const fmtTime = (t: number) => (chart === "bodyweight" ? formatShortDate(new Date(t).toISOString()) + " " + new Date(t).getFullYear()
    : p.group === "week" ? groupLabel + formatShortDate(new Date(t).toISOString()) : new Date(t).toLocaleDateString("en-GB", { month: "long", year: "numeric" }));

  return (
    <Page>
      <TopBar end={<button type="button" className="plainLink" onClick={() => downloadCsv(workouts, exercises, catName, unit)} aria-label="Export CSV"><Download size={20} aria-hidden /> CSV</button>} />
      <LargeTitle>Statistics</LargeTitle>

      <div className={s.tiles}>
        <div className={s.tile}><div className={s.tileLabel}>This week</div><div className={s.tileValue}>{thisWeek}</div></div>
        <div className={s.tile}><div className={s.tileLabel}>This year</div><div className={s.tileValue}>{thisYear}</div></div>
        <div className={s.tile}><div className={s.tileLabel}>Week streak</div><div className={s.tileValue}>{streak}</div></div>
        <div className={s.tile}><div className={s.tileLabel}>All workouts</div><div className={s.tileValue}>{done.length}</div></div>
      </div>

      <SectionHeader aside={chart === "volume" ? `${formatMass(totalVolume, unit)} in period` : undefined}>Progress</SectionHeader>
      <div className={s.card}>
        <div className={s.filters}>
          <Segmented label="Chart" value={chart} onChange={setChart}
            options={[{ value: "workouts", label: "Workouts" }, { value: "volume", label: "Volume" }, { value: "bodyweight", label: "Bodyweight" }]} />
          <Segmented label="Period" value={period} onChange={setPeriod} options={PERIODS.map((x) => ({ value: x.id, label: x.label }))} />
        </div>
        {chart === "bodyweight" ? (
          <LineChart points={series} trend={movingAverage(series, 5)} label="Bodyweight" formatValue={(v) => formatWeightIn(v, unit)}
            formatTime={fmtTime} formatTick={tickFormat(span)} />
        ) : (
          <BarChart points={series} label={chart === "workouts" ? "Workouts per period" : "Volume per period"}
            formatValue={chart === "workouts" ? (v) => formatNumber(v) : (v) => formatNumber(Math.round(toDisplay(v, unit) / 100) / 10) + "k"}
            formatTime={fmtTime} formatTick={tickFormat(span || 1)} />
        )}
      </div>

      {catTotals.length > 0 && (
        <>
          <SectionHeader aside={unit}>Volume by category</SectionHeader>
          <div className={s.card}>
            {catTotals.map(([c, v]) => (
              <div key={c} className={s.catRow}>
                <span>{catName.get(c) ?? c}</span>
                <span className={s.catTrack}><span className={s.catFill} style={{ width: `${(v / maxCat) * 100}%` }} /></span>
                <span className={s.catValue}>{Math.round(toDisplay(v, unit)).toLocaleString("en-GB")}</span>
              </div>
            ))}
          </div>
        </>
      )}

      <SectionHeader aside={`${list.length}`}>Exercises</SectionHeader>
      <div className={s.searchWrap}>
        <SearchField placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search exercises" />
      </div>
      <div className={s.chips} role="group" aria-label="Category filter">
        <button type="button" className={`${s.chip} ${cat === null ? s.chipActive : ""}`} onClick={() => setCat(null)}>All</button>
        {categories.map((c) => (
          <button key={c.id} type="button" className={`${s.chip} ${cat === c.id ? s.chipActive : ""}`} onClick={() => setCat(c.id)}>{c.name}</button>
        ))}
      </div>
      <List>
        {list.map(({ e, n }) => (
          <ListRow key={e.id} label={e.name} sub={`${catName.get(e.category) ?? e.category} · ${n} ${n === 1 ? "workout" : "workouts"}`} chevron onClick={() => navigate(`/exercise/${e.id}`)} />
        ))}
      </List>
      <TabBar />
    </Page>
  );
}
