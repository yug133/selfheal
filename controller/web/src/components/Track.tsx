// The recovery track: an incident drawn to scale in seconds since the first bad observation.
// Used on the overview (open incidents), in the recovery-times chart, and on the incident page.
import { useId, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { clock, dur } from "../lib/format";
import { axisSpan, tickLabel, tickStep, type Moment, type Timeline } from "../lib/timeline";
import { useWidth } from "../lib/useWidth";
import "./Track.css";

const PAD_L = 6;
const PAD_R = 10;
const BAR_Y = 11;
const BAR_H = 11;
const MID = BAR_Y + BAR_H / 2;

export interface TrackProps {
  timeline: Timeline;
  /** Seconds at the right edge (a shared scale). Defaults to axisSpan(): elapsed, last moment or 5 s. */
  max?: number;
  /** "attn" draws waiting as amber (approval), "fail" as red (escalation). */
  waitTone?: "attn" | "fail";
  axis?: boolean;
  /** Accessible name, e.g. "Timeline of incident 4". */
  label: string;
  /** When false the track is decorative (its values are given as text next to it). */
  interactive?: boolean;
}

export function Track({ timeline, max, waitTone = "attn", axis = true, label, interactive = true }: TrackProps) {
  const [ref, width] = useWidth<HTMLDivElement>(480);
  const uid = useId().replace(/:/g, "");
  const [active, setActive] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);

  const scaleMax = max != null ? Math.max(max, 1) : axisSpan(timeline);
  const inner = Math.max(40, width - PAD_L - PAD_R);
  const x = (s: number) => PAD_L + (Math.min(s, scaleMax) / scaleMax) * inner;
  const clipped = timeline.end > scaleMax + 0.01;

  const moments = timeline.moments;
  const step = tickStep(scaleMax, Math.max(2, Math.floor(inner / 70)));
  const ticks: number[] = [];
  for (let t = 0; t <= scaleMax + 1e-6; t += step) ticks.push(t);

  const h = axis ? 44 : 30;

  const onKey = (e: KeyboardEvent) => {
    if (!moments.length) return;
    const cur = active ?? moments.length - 1;
    let next = cur;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = Math.min(moments.length - 1, cur + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = Math.max(0, cur - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = moments.length - 1;
    else return;
    e.preventDefault();
    setActive(next);
  };

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    let best = -1;
    let bestD = 18;
    moments.forEach((m, n) => {
      const d = Math.abs(x(m.at) - px);
      if (d < bestD && m.at <= scaleMax) {
        best = n;
        bestD = d;
      }
    });
    setActive(best >= 0 ? best : null);
  };

  const shown = active ?? (focused ? moments.length - 1 : null);
  const tip = shown != null ? moments[shown] : null;
  const descId = `${uid}-desc`;

  return (
    <div
      ref={ref}
      className={`track ${interactive ? "track--interactive" : ""}`}
      tabIndex={interactive ? 0 : undefined}
      role={interactive ? "group" : undefined}
      aria-label={interactive ? `${label}. Use the arrow keys to step through events.` : undefined}
      aria-describedby={interactive ? descId : undefined}
      onKeyDown={interactive ? onKey : undefined}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        setActive(null);
      }}
    >
      <svg
        width={width}
        height={h}
        className="track__svg"
        aria-hidden="true"
        focusable="false"
        onPointerMove={interactive ? onMove : undefined}
        onPointerLeave={interactive ? () => !focused && setActive(null) : undefined}
      >
        <defs>
          <pattern id={`${uid}-hatch`} patternUnits="userSpaceOnUse" width="4" height="4" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="4" className="hatch-line" />
          </pattern>
        </defs>

        <line className="track__base" x1={PAD_L} x2={PAD_L + inner} y1={MID} y2={MID} />

        {timeline.segments.map((g, n) => {
          const x1 = x(g.from);
          const x2 = x(Math.min(g.to, scaleMax));
          const w = Math.max(g.kind === "detect" ? 1.5 : 0, x2 - x1);
          if (g.kind === "detect")
            return <rect key={n} className="seg seg--detect" x={x1} y={BAR_Y} width={w} height={BAR_H} />;
          if (g.kind === "recover")
            return (
              <g key={n} className={`seg seg--recover ${g.open ? "is-open" : timeline.resolved ? "is-done" : "is-open"}`}>
                <rect x={x1} y={BAR_Y + 0.5} width={w} height={BAR_H - 1} fill={`url(#${uid}-hatch)`} />
                <rect x={x1} y={BAR_Y + 0.5} width={w} height={BAR_H - 1} className="seg__outline" />
              </g>
            );
          if (g.kind === "wait")
            return <line key={n} className={`seg seg--wait seg--wait-${waitTone}`} x1={x1 + 2} x2={x1 + w} y1={MID} y2={MID} />;
          return <line key={n} className="seg seg--cleared" x1={x1} x2={x1 + w} y1={MID} y2={MID} />;
        })}

        {clipped && (
          <g className="track__break" transform={`translate(${PAD_L + inner - 3},0)`}>
            <rect x={-3} y={BAR_Y - 2} width={7} height={BAR_H + 4} className="track__break-gap" />
            <line x1={-3} y1={BAR_Y + BAR_H + 2} x2={1} y2={BAR_Y - 2} />
            <line x1={1} y1={BAR_Y + BAR_H + 2} x2={5} y2={BAR_Y - 2} />
          </g>
        )}

        {moments.map((m, n) => (m.at <= scaleMax ? <MomentShapeEl key={m.key} m={m} cx={x(m.at)} active={n === shown} /> : null))}

        {axis && (
          <g className="track__axis">
            {ticks.map((t) => (
              <g key={t} transform={`translate(${x(t)},0)`}>
                <line y1={BAR_Y + BAR_H + 3} y2={BAR_Y + BAR_H + 7} />
                <text y={BAR_Y + BAR_H + 19} textAnchor={t === 0 ? "start" : "middle"} dx={t === 0 ? -2 : 0}>
                  {tickLabel(t)}
                </text>
              </g>
            ))}
          </g>
        )}
      </svg>

      {tip && (
        <div
          className="track__tip"
          style={{ left: Math.min(Math.max(x(Math.min(tip.at, scaleMax)), 70), width - 70) }}
          aria-hidden="true"
        >
          <strong>{tip.label}</strong>
          <span>
            {clock(timeline.t0 + tip.at * 1000)}
            {tip.at > 0 ? `, ${dur(tip.at)} after first bad` : ""}
          </span>
        </div>
      )}

      {interactive && (
        <ul id={descId} className="sr-only">
          {moments.map((m) => (
            <li key={m.key}>
              {m.label} at {clock(timeline.t0 + m.at * 1000)}
              {m.at > 0 ? `, ${dur(m.at)} after the first bad observation` : ""}.
            </li>
          ))}
        </ul>
      )}
      {interactive && (
        <div className="sr-only" aria-live="polite">
          {focused && tip ? `${tip.label}, ${clock(timeline.t0 + tip.at * 1000)}${tip.at > 0 ? `, ${dur(tip.at)} after first bad` : ""}` : ""}
        </div>
      )}
    </div>
  );
}

function MomentShapeEl({ m, cx, active }: { m: Moment; cx: number; active: boolean }) {
  const cls = `mom mom--${m.shape} ${active ? "is-active" : ""}`;
  const y = MID;
  switch (m.shape) {
    case "tick":
      return <line className={cls} x1={cx} x2={cx} y1={BAR_Y - 5} y2={BAR_Y + BAR_H + 2} />;
    case "diamond":
      return <path className={cls} d={`M${cx} ${y - 6} L${cx + 6} ${y} L${cx} ${y + 6} L${cx - 6} ${y} Z`} />;
    case "cross":
      return (
        <g className={cls}>
          <circle cx={cx} cy={y} r={6.5} className="mom__halo" />
          <path d={`M${cx - 4} ${y - 4} L${cx + 4} ${y + 4} M${cx + 4} ${y - 4} L${cx - 4} ${y + 4}`} />
        </g>
      );
    case "ring":
      return <circle className={cls} cx={cx} cy={BAR_Y - 5} r={3} />;
    case "square":
      return <rect className={cls} x={cx - 3} y={BAR_Y - 8} width={6} height={6} />;
    case "dot":
      return <circle className={cls} cx={cx} cy={y} r={5.5} />;
    case "triangle":
      return <path className={cls} d={`M${cx} ${y - 7} L${cx + 7} ${y + 5.5} L${cx - 7} ${y + 5.5} Z`} />;
    case "cleared":
      return <rect className={cls} x={cx - 1.5} y={BAR_Y - 3} width={3} height={BAR_H + 6} />;
    case "now":
      return <line className={cls} x1={cx} x2={cx} y1={BAR_Y - 6} y2={BAR_Y + BAR_H + 3} />;
  }
}

/**
 * Visible key for the track. Shown once per screen region that contains tracks, and lists every shape a
 * track in that region can draw (see MomentShapeEl and the segments above).
 */
export function TrackKey({
  waitTone = "attn",
  compact = false,
  cleared = false,
  now = false,
}: {
  waitTone?: "attn" | "fail" | "both";
  compact?: boolean;
  /** A track here can show "Condition cleared (not verified)". */
  cleared?: boolean;
  /** A track here is still open and draws the dashed Now line. */
  now?: boolean;
}) {
  const uid = useId().replace(/:/g, "");
  const sw = (content: ReactNode, w = 22) => (
    <svg width={w} height={14} aria-hidden="true" focusable="false" className="key__sw">
      <defs>
        <pattern id={`${uid}-h`} patternUnits="userSpaceOnUse" width="4" height="4" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="4" className="hatch-line" />
        </pattern>
      </defs>
      {content}
    </svg>
  );
  return (
    <ul className={`track-key ${compact ? "track-key--compact" : ""}`} aria-label="Key for the timelines">
      <li>{sw(<rect className="seg seg--detect" x="1" y="2" width="20" height="10" />)}Detecting</li>
      <li>
        {sw(
          <g className="seg seg--recover is-done">
            <rect x="1" y="2.5" width="20" height="9" fill={`url(#${uid}-h)`} />
            <rect x="1" y="2.5" width="20" height="9" className="seg__outline" />
          </g>,
        )}
        Recovering and verifying
      </li>
      <li>
        {waitTone === "both"
          ? sw(
              <>
                <line className="seg seg--wait seg--wait-fail" x1="3" x2="13" y1="7" y2="7" />
                <line className="seg seg--wait seg--wait-attn" x1="19" x2="29" y1="7" y2="7" />
              </>,
              32,
            )
          : sw(<line className={`seg seg--wait seg--wait-${waitTone}`} x1="3" x2="21" y1="7" y2="7" />)}
        Waiting for a person
      </li>
      <li>{sw(<line className="mom mom--tick" x1="11" x2="11" y1="0" y2="14" />)}First bad observation</li>
      <li>{sw(<path className="mom mom--diamond" d="M11 1 L17 7 L11 13 L5 7 Z" />, 22)}Detected</li>
      <li>{sw(<rect className="mom mom--square" x="8" y="4" width="6" height="6" />)}Action sent or approved</li>
      <li>{sw(<circle className="mom mom--ring" cx="11" cy="7" r="3" />)}Attempt done on the node</li>
      <li>
        {sw(
          <g className="mom mom--cross">
            <path d="M7 3 L15 11 M15 3 L7 11" />
          </g>,
        )}
        Attempt failed
      </li>
      <li>{sw(<path className="mom mom--triangle" d="M11 1 L17.5 12.5 L4.5 12.5 Z" />)}Escalated</li>
      <li>{sw(<circle className="mom mom--dot" cx="11" cy="7" r="5" />)}Verified healthy</li>
      {cleared && <li>{sw(<rect className="mom mom--cleared" x="9.5" y="0" width="3" height="14" />)}Cleared, not verified</li>}
      {now && <li>{sw(<line className="mom mom--now" x1="11" x2="11" y1="0" y2="14" />)}Now</li>}
    </ul>
  );
}
