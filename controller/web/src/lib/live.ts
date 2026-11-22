// The one data layer for the whole app: a single server-sent-events connection to /api/v1/stream,
// with polling of /api/v1/overview every 3 s while the stream is down. Both pages read from here.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getIncident, getMetrics, getOverview, HttpError } from "./api";
import type { IncidentDetail, MetricPoint, Overview } from "./types";

export type Conn = "connecting" | "live" | "reconnecting" | "unreachable";

export interface LiveState {
  overview: Overview | null;
  /** Client clock (ms) when the current overview arrived. */
  receivedAt: number | null;
  /** serverNow - clientNow, measured when the overview arrived. */
  offset: number;
  conn: Conn;
  /** Client clock (ms) when `conn` last changed. */
  connSince: number;
  /** Increments whenever a new overview arrives. */
  version: number;
}

const POLL_MS = 3000;
const QUIET_CHECK_MS = 20000; // stream pushes only on change; confirm the controller is still there

let state: LiveState = {
  overview: null,
  receivedAt: null,
  offset: 0,
  conn: "connecting",
  connSince: Date.now(),
  version: 0,
};
const listeners = new Set<() => void>();

function set(patch: Partial<LiveState>) {
  if (patch.conn && patch.conn !== state.conn) patch.connSince = Date.now();
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function accept(ov: Overview) {
  const now = Date.now();
  const server = Date.parse(ov.now);
  set({
    overview: ov,
    receivedAt: now,
    offset: Number.isFinite(server) ? server - now : 0,
    version: state.version + 1,
  });
}

let es: EventSource | null = null;
let streamUp = false;
let pollTimer: number | undefined;
let reopenTimer: number | undefined;
let quietTimer: number | undefined;
let started = false;

async function pollOnce() {
  try {
    accept(await getOverview());
    if (!streamUp) set({ conn: "reconnecting" });
  } catch {
    set({ conn: "unreachable" });
  }
}

function startPolling() {
  if (pollTimer !== undefined) return;
  void pollOnce();
  pollTimer = window.setInterval(pollOnce, POLL_MS);
}

function stopPolling() {
  if (pollTimer !== undefined) window.clearInterval(pollTimer);
  pollTimer = undefined;
}

function armQuietCheck() {
  window.clearTimeout(quietTimer);
  quietTimer = window.setTimeout(async () => {
    if (!streamUp) return;
    try {
      accept(await getOverview());
    } catch {
      streamUp = false;
      set({ conn: "unreachable" });
      startPolling();
    }
    armQuietCheck();
  }, QUIET_CHECK_MS);
}

function openStream() {
  es?.close();
  es = new EventSource("/api/v1/stream");
  es.addEventListener("overview", (ev) => {
    try {
      accept(JSON.parse((ev as MessageEvent<string>).data) as Overview);
    } catch {
      return;
    }
    streamUp = true;
    stopPolling();
    set({ conn: "live" });
    armQuietCheck();
  });
  es.onerror = () => {
    streamUp = false;
    if (state.conn === "live" || state.conn === "connecting") set({ conn: state.overview ? "reconnecting" : "connecting" });
    startPolling();
    // An HTTP error (e.g. 503) closes an EventSource for good; reopen it ourselves.
    if (es && es.readyState === EventSource.CLOSED) {
      window.clearTimeout(reopenTimer);
      reopenTimer = window.setTimeout(openStream, POLL_MS);
    }
  };
}

export function startLive() {
  if (started) return;
  started = true;
  openStream();
  // Fetch once straight away so the first paint does not wait for the stream.
  getOverview().then(
    (ov) => {
      if (!state.overview) accept(ov);
    },
    () => {
      if (!state.overview) startPolling();
    },
  );
}

/**
 * Fetches the overview now, outside the stream and polling, e.g. after the controller refused an action
 * because the incident changed. Every page re-reads from the new overview. Resolves false if it failed.
 */
export async function refreshNow(): Promise<boolean> {
  try {
    accept(await getOverview());
    return true;
  } catch {
    return false;
  }
}

export function useLive(): LiveState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

// ------------------------------------------------------------------------------------------- clock
const tickListeners = new Set<() => void>();
let tick = Date.now();
let tickTimer: number | undefined;

/** Client time, re-rendering once a second. One shared timer for the whole app. */
export function useNow(): number {
  return useSyncExternalStore(
    (l) => {
      tickListeners.add(l);
      if (tickTimer === undefined) {
        tickTimer = window.setInterval(() => {
          tick = Date.now();
          tickListeners.forEach((f) => f());
        }, 1000);
      }
      return () => {
        tickListeners.delete(l);
        if (tickListeners.size === 0) {
          window.clearInterval(tickTimer);
          tickTimer = undefined;
        }
      };
    },
    () => tick,
  );
}

/** Current time on the controller's clock (ms), so incident durations are not skewed by the client clock. */
export function useServerNow(): number {
  const now = useNow();
  const { offset } = useLive();
  return now + offset;
}

// ---------------------------------------------------------------------------------- incident detail
export type DetailState =
  | { status: "loading" }
  | { status: "ok"; data: IncidentDetail }
  | { status: "notfound" }
  | { status: "error"; message: string; data?: IncidentDetail };

/** Incident detail, refetched whenever the shared stream delivers a new overview. Only the newest answer is used. */
export function useIncidentDetail(id: number): DetailState {
  const { version } = useLive();
  const [st, setSt] = useState<DetailState>({ status: "loading" });
  const last = useRef<IncidentDetail | undefined>(undefined);
  const missing = useRef(false);
  const seenId = useRef(id);

  if (seenId.current !== id) {
    seenId.current = id;
    last.current = undefined;
    missing.current = false;
  }

  useEffect(() => {
    if (missing.current) return; // 404: don't ask again on every update; reload the page to retry
    let cancelled = false;
    getIncident(id).then(
      (data) => {
        if (cancelled) return;
        last.current = data;
        setSt({ status: "ok", data });
      },
      (e: unknown) => {
        if (cancelled) return;
        if (e instanceof HttpError && e.status === 404) {
          missing.current = true;
          setSt({ status: "notfound" });
        } else {
          setSt({ status: "error", message: e instanceof Error ? e.message : "request failed", data: last.current });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [id, version]);

  return st;
}

// ------------------------------------------------------------------------------------------ metrics
const METRICS_MS = 10000;

export interface MetricsState {
  points: MetricPoint[] | null;
  fetchedAt: number | null;
  failed: boolean;
}

/** 15-minute CPU and memory history for one node, refreshed every 10 s. */
export function useMetrics(node: string): MetricsState {
  const [st, setSt] = useState<MetricsState>({ points: null, fetchedAt: null, failed: false });
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const r = await getMetrics(node, 15);
        if (!cancelled) setSt({ points: r.points, fetchedAt: Date.now(), failed: false });
      } catch {
        if (!cancelled) setSt((s) => ({ ...s, failed: true }));
      }
    };
    void load();
    const t = window.setInterval(load, METRICS_MS);
    return () => {
      cancelled = true;
      window.clearInterval(t);
    };
  }, [node]);
  return st;
}
