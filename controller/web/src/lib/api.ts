import type { IncidentDetail, MetricPoint, Overview } from "./types";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function getJson<T>(url: string, timeoutMs = 5000): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { Accept: "application/json" }, cache: "no-store" });
    if (!r.ok) throw new HttpError(r.status, await errorText(r));
    return (await r.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

/** FastAPI errors are {"detail": "..."}; fall back to the status line. */
async function errorText(r: Response): Promise<string> {
  try {
    const body = await r.json();
    if (body && typeof body.detail === "string") return body.detail;
  } catch {
    /* not JSON */
  }
  return r.statusText || `HTTP ${r.status}`;
}

export const getOverview = () => getJson<Overview>("/api/v1/overview");
export const getIncident = (id: number) => getJson<IncidentDetail>(`/api/v1/incidents/${id}`);
export const getMetrics = (node: string, minutes = 15) =>
  getJson<{ node: string; minutes: number; points: MetricPoint[] }>(
    `/api/v1/metrics?node=${encodeURIComponent(node)}&minutes=${minutes}`,
  );

export type ApproveResult = { ok: true } | { ok: false; status: number | null; message: string };

/** POST approve. The X-Selfheal-UI header is the controller's CSRF guard (403 without it). */
export async function approve(id: number): Promise<ApproveResult> {
  try {
    const r = await fetch(`/api/v1/incidents/${id}/approve`, {
      method: "POST",
      headers: { "X-Selfheal-UI": "1", Accept: "application/json" },
    });
    if (r.ok) return { ok: true };
    return { ok: false, status: r.status, message: await errorText(r) };
  } catch {
    return { ok: false, status: null, message: "" };
  }
}
