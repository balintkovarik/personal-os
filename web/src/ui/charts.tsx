// Small SVG charts drawn from tokens: one series, recessive grid, a tooltip that follows touch.
import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { Point } from "../domain/stats";
import s from "./charts.module.css";

const PAD = { top: 28, right: 8, bottom: 22, left: 40 };

/** Size of the chart box in CSS pixels, so text in the SVG is never stretched. */
function useSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 320, h: 240 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = (w: number, h: number) => setSize((old) => (w && (old.w !== w || old.h !== h) ? { w, h } : old));
    const ro = new ResizeObserver(([e]) => update(e.contentRect.width, e.contentRect.height));
    ro.observe(el);
    const r = el.getBoundingClientRect();
    update(r.width, r.height);
    return () => ro.disconnect();
  });
  return [ref, size.w, size.h] as const;
}

/** Up to five round tick values covering [min, max]. */
function ticks(min: number, max: number): number[] {
  if (min === max) { min = min === 0 ? 0 : min * 0.9; max = max === 0 ? 1 : max * 1.1; }
  const span = max - min;
  const raw = span / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((m) => span / m <= 4) ?? raw;
  const out: number[] = [];
  for (let v = Math.floor(min / step) * step; v <= max + step * 0.001; v += step) out.push(Math.round(v * 1000) / 1000);
  if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}

type Common = {
  points: Point[];
  formatValue: (v: number) => string;
  formatTime: (t: number) => string;
  /** Short label for an x-axis tick. */
  formatTick: (t: number) => string;
  label: string;
};

function nearest(points: Point[], xOf: (t: number) => number, x: number) {
  let best = 0;
  points.forEach((p, i) => { if (Math.abs(xOf(p.t) - x) < Math.abs(xOf(points[best].t) - x)) best = i; });
  return best;
}

/** Thin line of raw values plus a thick moving-average trend line. */
export function LineChart({ points, trend, formatValue, formatTime, formatTick, label, zeroBased = false }: Common & { trend?: Point[]; zeroBased?: boolean }) {
  const [ref, width, height] = useSize();
  const [active, setActive] = useState<number | null>(null);
  if (points.length === 0) return <div className={s.empty}>No data in this period</div>;
  const vals = [...points, ...(trend ?? [])].map((p) => p.v);
  const yt = ticks(zeroBased ? 0 : Math.min(...vals), Math.max(...vals));
  const t0 = points[0].t;
  const t1 = points[points.length - 1].t;
  const xOf = (t: number) => (t1 === t0 ? (PAD.left + width - PAD.right) / 2 : PAD.left + ((t - t0) / (t1 - t0)) * (width - PAD.left - PAD.right));
  const yOf = (v: number) => PAD.top + (1 - (v - yt[0]) / (yt[yt.length - 1] - yt[0])) * (height - PAD.top - PAD.bottom);
  const path = (ps: Point[]) => ps.map((p, i) => `${i ? "L" : "M"}${xOf(p.t).toFixed(1)},${yOf(p.v).toFixed(1)}`).join("");
  const xTicks = points.length === 1 ? [t0] : [t0, t0 + (t1 - t0) / 2, t1];

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setActive(nearest(points, xOf, e.clientX - r.left));
  };
  const a = active !== null ? points[active] : null;

  return (
    <figure>
      <div ref={ref} className={s.chart}>
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={label}
          onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setActive(null)}>
          {yt.map((v) => (
            <g key={v}>
              <line className={s.grid} x1={PAD.left} x2={width - PAD.right} y1={yOf(v)} y2={yOf(v)} />
              <text className={s.axis} x={PAD.left - 6} y={yOf(v) + 4} textAnchor="end">{formatValue(v)}</text>
            </g>
          ))}
          {xTicks.map((t, i) => (
            <text key={i} className={s.axis} x={xOf(t)} y={height - 4} textAnchor={i === 0 ? "start" : i === xTicks.length - 1 ? "end" : "middle"}>{formatTick(t)}</text>
          ))}
          {trend && points.length > 2 && <path className={s.raw} d={path(points)} />}
          <path className={s.trend} d={path(trend && points.length > 2 ? trend : points)} />
          {points.length <= 2 && points.map((p) => <circle key={p.t} className={s.dot} cx={xOf(p.t)} cy={yOf(p.v)} r={4} />)}
          {a && (
            <>
              <line className={s.crosshair} x1={xOf(a.t)} x2={xOf(a.t)} y1={PAD.top} y2={height - PAD.bottom} />
              <circle className={s.dot} cx={xOf(a.t)} cy={yOf(a.v)} r={5} />
            </>
          )}
        </svg>
        {a && (
          <div className={s.tooltip} style={{ left: `clamp(var(--space-8), ${xOf(a.t)}px, calc(100% - var(--space-8)))` }}>
            <div className={s.tooltipValue}>{formatValue(a.v)}</div>
            <div className={s.tooltipDate}>{formatTime(a.t)}</div>
          </div>
        )}
      </div>
      {trend && points.length > 2 && (
        <figcaption className={s.legend}>
          <span><span className={s.swatchRaw} />Each point</span>
          <span><span className={s.swatchTrend} />Trend (moving average)</span>
        </figcaption>
      )}
    </figure>
  );
}

/** One bar per group, zero-based. */
export function BarChart({ points, formatValue, formatTime, formatTick, label }: Common) {
  const [ref, width, height] = useSize();
  const [active, setActive] = useState<number | null>(null);
  if (points.length === 0) return <div className={s.empty}>No data in this period</div>;
  const yt = ticks(0, Math.max(...points.map((p) => p.v)));
  const inner = width - PAD.left - PAD.right;
  const slot = inner / points.length;
  const bw = Math.max(2, Math.min(28, slot - 2));
  const xOf = (i: number) => PAD.left + slot * i + slot / 2;
  const yOf = (v: number) => PAD.top + (1 - v / yt[yt.length - 1]) * (height - PAD.top - PAD.bottom);
  const base = yOf(0);
  const every = Math.ceil(points.length / 4);
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setActive(Math.min(points.length - 1, Math.max(0, Math.floor((e.clientX - r.left - PAD.left) / slot))));
  };
  const a = active !== null ? points[active] : null;
  return (
    <figure>
      <div ref={ref} className={s.chart}>
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={label}
          onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setActive(null)}>
          {yt.map((v) => (
            <g key={v}>
              <line className={s.grid} x1={PAD.left} x2={width - PAD.right} y1={yOf(v)} y2={yOf(v)} />
              <text className={s.axis} x={PAD.left - 6} y={yOf(v) + 4} textAnchor="end">{formatValue(v)}</text>
            </g>
          ))}
          {points.map((p, i) => {
            const h = Math.max(0, base - yOf(p.v));
            const r = Math.min(4, bw / 2, h);
            const x = xOf(i) - bw / 2;
            const y = base - h;
            // Rounded top, square base anchored to the axis.
            const d = `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${base}Z`;
            return <path key={p.t} className={i === active ? s.barActive : s.bar} d={d} />;
          })}
          {points.map((p, i) => (i % every === 0 ? (
            <text key={p.t} className={s.axis} x={xOf(i)} y={height - 4} textAnchor="middle">{formatTick(p.t)}</text>
          ) : null))}
        </svg>
        {a && active !== null && (
          <div className={s.tooltip} style={{ left: `clamp(var(--space-8), ${xOf(active)}px, calc(100% - var(--space-8)))` }}>
            <div className={s.tooltipValue}>{formatValue(a.v)}</div>
            <div className={s.tooltipDate}>{formatTime(a.t)}</div>
          </div>
        )}
      </div>
    </figure>
  );
}
