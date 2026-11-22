// 15-minute CPU and memory trend for one node, from /api/v1/metrics. Real samples only: periods
// without reports are drawn as gaps (never interpolated across).
import { useId, useState, type KeyboardEvent, type PointerEvent } from "react";
import { clock, dur, pct } from "../lib/format";
import type { MetricPoint } from "../lib/types";
import { useWidth } from "../lib/useWidth";
import "./TrendChart.css";

const L = 34; // room for y labels
const R = 4;
const T = 4;
const PH = 30; // plot height
const H = T + PH + 15;

interface P {
  t: number;
  cpu: number | null;
  mem: number | null;
}

/** Splits samples into runs separated by gaps longer than `gap` ms. */
function runs(points: P[], gap: number): P[][] {
  const out: P[][] = [];
  let cur: P[] = [];
  for (const p of points) {
    if (cur.length && p.t - cur[cur.length - 1].t > gap) {
      out.push(cur);
      cur = [];
    }
    cur.push(p);
  }
  if (cur.length) out.push(cur);
  return out;
}

export function TrendChart({
  node,
  points,
  nowMs,
  minutes = 15,
}: {
  node: string;
  points: MetricPoint[] | null;
  nowMs: number;
  minutes?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>(200);
  const uid = useId().replace(/:/g, "");
  const [active, setActive] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);

  const start = nowMs - minutes * 60_000;
  const pts: P[] = (points ?? [])
    .map((p) => ({ t: Date.parse(p.ts), cpu: p.cpu, mem: p.mem }))
    .filter((p) => Number.isFinite(p.t) && p.t >= start - 5000)
    .sort((a, b) => a.t - b.t);

  const dts = pts.slice(1).map((p, n) => p.t - pts[n].t).sort((a, b) => a - b);
  const median = dts.length ? dts[Math.floor(dts.length / 2)] : 3000;
  const gapMs = Math.max(12_000, median * 3); // the controller calls a node offline after 12 s
  const series = runs(pts, gapMs);

  const inner = Math.max(40, width - L - R);
  const x = (t: number) => L + ((Math.max(start, Math.min(nowMs, t)) - start) / (nowMs - start)) * inner;
  const y = (v: number) => T + PH - (Math.max(0, Math.min(100, v)) / 100) * PH;

  const gaps: [number, number][] = [];
  for (let n = 1; n < series.length; n++) gaps.push([series[n - 1][series[n - 1].length - 1].t, series[n][0].t]);
  if (pts.length && nowMs - pts[pts.length - 1].t > gapMs) gaps.push([pts[pts.length - 1].t, nowMs]);

  const path = (run: P[], key: "cpu" | "mem") => {
    let d = "";
    let pen = false;
    for (const p of run) {
      const v = p[key];
      if (v == null) {
        pen = false;
        continue;
      }
      d += `${pen ? "L" : "M"}${x(p.t).toFixed(1)} ${y(v).toFixed(1)}`;
      pen = true;
    }
    return d;
  };

  const stats = (key: "cpu" | "mem") => {
    const vs = pts.map((p) => p[key]).filter((v): v is number => v != null);
    if (!vs.length) return "no data";
    return `latest ${pct(vs[vs.length - 1])}, range ${pct(Math.min(...vs))} to ${pct(Math.max(...vs))}`;
  };
  const summary = pts.length
    ? `CPU and memory on ${node}, last ${minutes} minutes. CPU ${stats("cpu")}. Memory ${stats("mem")}.` +
      (gaps.length
        ? ` ${gaps.length === 1 ? "One period" : `${gaps.length} periods`} with no reports: ${gaps
            .map(([a, b]) => `${clock(a)} to ${b >= nowMs - 1000 ? "now" : clock(b)}`)
            .join(", ")}.`
        : "")
    : `No CPU or memory samples from ${node} in the last ${minutes} minutes.`;

  const onKey = (e: KeyboardEvent) => {
    if (!pts.length) return;
    const cur = active ?? pts.length - 1;
    const big = Math.max(1, Math.round(pts.length / 15));
    let next = cur;
    if (e.key === "ArrowRight") next = cur + 1;
    else if (e.key === "ArrowLeft") next = cur - 1;
    else if (e.key === "PageUp") next = cur - big;
    else if (e.key === "PageDown") next = cur + big;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = pts.length - 1;
    else return;
    e.preventDefault();
    setActive(Math.max(0, Math.min(pts.length - 1, next)));
  };

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!pts.length) return;
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    let best = 0;
    let bestD = Infinity;
    pts.forEach((p, n) => {
      const d = Math.abs(x(p.t) - px);
      if (d < bestD) {
        best = n;
        bestD = d;
      }
    });
    setActive(bestD < 14 ? best : null);
  };

  const shown = active ?? (focused && pts.length ? pts.length - 1 : null);
  const ap = shown != null ? pts[shown] : null;
  const tipText = ap
    ? `${clock(ap.t)}: CPU ${ap.cpu != null ? pct(ap.cpu) : "no value"}, memory ${ap.mem != null ? pct(ap.mem) : "no value"}`
    : "";

  return (
    <div
      ref={ref}
      className="trend"
      tabIndex={0}
      role="group"
      aria-label={`${summary} Use the arrow keys to read individual samples.`}
      onKeyDown={onKey}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        setActive(null);
      }}
    >
      <svg width={width} height={H} aria-hidden="true" focusable="false" onPointerMove={onMove} onPointerLeave={() => !focused && setActive(null)}>
        <defs>
          <pattern id={`${uid}-gap`} patternUnits="userSpaceOnUse" width="4" height="4" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="4" className="trend__gap-line" />
          </pattern>
        </defs>
        {/* y axis: 0 and 100 %, gridline at 50 */}
        <line className="trend__grid" x1={L} x2={L + inner} y1={y(100)} y2={y(100)} />
        <line className="trend__grid" x1={L} x2={L + inner} y1={y(50)} y2={y(50)} />
        <line className="trend__axis" x1={L} x2={L + inner} y1={y(0)} y2={y(0)} />
        <text className="trend__label" x={L - 4} y={y(100) + 4} textAnchor="end">
          100 %
        </text>
        <text className="trend__label" x={L - 4} y={y(0)} textAnchor="end">
          0 %
        </text>
        <text className="trend__label" x={L} y={H - 2}>
          −{minutes} min
        </text>
        <text className="trend__label" x={L + inner} y={H - 2} textAnchor="end">
          now
        </text>

        {gaps.map(([a, b], n) => {
          const gx = x(a);
          const gw = Math.max(2, x(b) - gx);
          return (
            <g key={n}>
              <rect className="trend__gap" x={gx} y={T} width={gw} height={PH} fill={`url(#${uid}-gap)`} />
              {gw > 48 && (
                <text className="trend__label trend__gap-text" x={gx + gw / 2} y={T + PH / 2 + 4} textAnchor="middle">
                  no reports
                </text>
              )}
            </g>
          );
        })}

        {series.map((run, n) => (
          <g key={n}>
            {run.length === 1 ? (
              <>
                {run[0].cpu != null && <circle className="trend__dot-cpu" cx={x(run[0].t)} cy={y(run[0].cpu)} r={1.6} />}
                {run[0].mem != null && <circle className="trend__dot-mem" cx={x(run[0].t)} cy={y(run[0].mem)} r={1.6} />}
              </>
            ) : (
              <>
                <path className="trend__mem" d={path(run, "mem")} />
                <path className="trend__cpu" d={path(run, "cpu")} />
              </>
            )}
          </g>
        ))}

        {ap && (
          <g className="trend__cursor">
            <line x1={x(ap.t)} x2={x(ap.t)} y1={T} y2={T + PH} />
            {ap.cpu != null && <circle cx={x(ap.t)} cy={y(ap.cpu)} r={2.8} className="trend__cursor-cpu" />}
            {ap.mem != null && <circle cx={x(ap.t)} cy={y(ap.mem)} r={2.8} className="trend__cursor-mem" />}
          </g>
        )}
      </svg>
      {ap && (
        <div className="trend__tip" style={{ left: Math.min(Math.max(x(ap.t), 80), width - 80) }} aria-hidden="true">
          {tipText}
        </div>
      )}
      <div className="sr-only" aria-live="polite">
        {focused ? tipText : ""}
      </div>
      {!pts.length && points && <span className="trend__empty">no samples in {dur(minutes * 60, { precise: false })}</span>}
    </div>
  );
}

export function TrendKey() {
  return (
    <span className="trend-key">
      <svg width="16" height="8" aria-hidden="true">
        <line x1="0" x2="16" y1="4" y2="4" className="trend__cpu" />
      </svg>
      CPU
      <svg width="16" height="8" aria-hidden="true">
        <line x1="0" x2="16" y1="4" y2="4" className="trend__mem" />
      </svg>
      memory
    </span>
  );
}
