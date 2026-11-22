// Formatting shared by every screen. Times are shown in local time, 24-hour, HH:MM:SS.
// Units are separated from numbers by a no-break space so "5.9 s" never wraps.

const NBSP = " ";

const timeFmt = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const dateFmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

/** Milliseconds since epoch for an ISO string, or NaN. */
export function ms(iso: string | null | undefined): number {
  return iso ? Date.parse(iso) : NaN;
}

/** Local HH:MM:SS. Adds the date when the moment is not today. */
export function clock(iso: string | null | undefined | number, today = Date.now()): string {
  const t = typeof iso === "number" ? iso : ms(iso);
  if (!Number.isFinite(t)) return "";
  const d = new Date(t);
  const sameDay = new Date(today).toDateString() === d.toDateString();
  return sameDay ? timeFmt.format(d) : `${dateFmt.format(d)} ${timeFmt.format(d)}`;
}

/** Duration in seconds, written the way an operator reads it: 1.7 s, 25.1 s, 3 min 12 s, 1 h 4 min. */
export function dur(seconds: number, opts: { precise?: boolean } = {}): string {
  const precise = opts.precise ?? true;
  if (!Number.isFinite(seconds)) return "";
  const s = Math.max(0, seconds);
  if (s < 60) {
    const v = precise ? s.toFixed(1) : String(Math.floor(s));
    return `${v}${NBSP}s`;
  }
  if (s < 3600) {
    const m = Math.floor(s / 60);
    const r = Math.floor(s % 60);
    return r === 0 ? `${m}${NBSP}min` : `${m}${NBSP}min ${r}${NBSP}s`;
  }
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}${NBSP}h ${m}${NBSP}min`;
}

/** Seconds between two ISO strings (b - a), or NaN. */
export function between(a: string | null | undefined, b: string | null | undefined | number): number {
  const tb = typeof b === "number" ? b : ms(b);
  return (tb - ms(a)) / 1000;
}

export function pct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "";
  return `${Math.round(v)}${NBSP}%`;
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Natural-language list: "a", "a and b", "a, b and c". */
export function listJoin(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

/** Last non-empty line of a block of output. */
export function lastLine(text: string | null | undefined): string {
  const lines = (text ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  return lines[lines.length - 1] ?? "";
}

/** Parses a JSON string column; returns the original string when it is not JSON. */
export function parseJsonish(text: string | null | undefined): unknown {
  if (text == null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The browser's time zone for captions, e.g. "IST, UTC+05:30" or "India Standard Time, UTC+05:30". */
export function localZone(at = Date.now()): { label: string; isUtc: boolean } {
  const d = new Date(at);
  const off = -d.getTimezoneOffset();
  const hhmm = `${off < 0 ? "-" : "+"}${String(Math.floor(Math.abs(off) / 60)).padStart(2, "0")}:${String(Math.abs(off) % 60).padStart(2, "0")}`;
  const zoneName = (style: "short" | "long") =>
    new Intl.DateTimeFormat(undefined, { timeZoneName: style }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value ?? "";
  // A short name like "IST" when the locale has one; otherwise the long name ("India Standard Time"),
  // never a guessed abbreviation. GMT+5:30-style names add nothing to the UTC offset.
  const short = zoneName("short");
  const name = /^[A-Za-z]{2,5}$/.test(short) && !/^(GMT|UTC)$/.test(short) ? short : zoneName("long");
  const useful = name && !/^(GMT|UTC|Coordinated Universal Time)([+-−]|$)/.test(name);
  return { label: useful ? `${name}, UTC${hhmm}` : `UTC${hhmm}`, isUtc: off === 0 };
}
