// Node health, compact: one row per node (two lines), so 2 or 10 nodes use the same layout.
import { clock, dur, pct } from "../lib/format";
import type { Kind } from "../lib/incident";
import { useMetrics, useNow, useServerNow } from "../lib/live";
import type { NodeView, Probe, ServiceState } from "../lib/types";
import { StatusMark } from "./StatusMark";
import { TrendChart, TrendKey } from "./TrendChart";
import "./NodesTable.css";

export function NodesTable({ nodes, receivedAt }: { nodes: NodeView[]; receivedAt: number | null }) {
  const up = nodes.filter((n) => n.online).length;
  return (
    <section className="nodes" aria-labelledby="nodes-title">
      <div className="block-head">
        <h2 id="nodes-title" className="section-title">
          Nodes
        </h2>
        <p className="section-sub">
          {up} of {nodes.length} reporting. A node counts as offline after 12 s without a report.
        </p>
      </div>
      {nodes.length === 0 ? (
        <p className="empty-note">No nodes are configured. Add them to controller/config.json.</p>
      ) : (
        <table className="dense nodes__table">
          <thead>
            <tr>
              <th scope="col">Node</th>
              <th scope="col">State</th>
              <th scope="col" className="num">
                Last report
              </th>
              <th scope="col" className="num">
                CPU
              </th>
              <th scope="col" className="num">
                Memory
              </th>
              <th scope="col" className="num">
                Disk
              </th>
              <th scope="col" className="nodes__trend-h">
                Last 15 min: <TrendKey />
              </th>
            </tr>
          </thead>
          {nodes.map((n) => (
            <NodeRows key={n.name} node={n} receivedAt={receivedAt} />
          ))}
        </table>
      )}
    </section>
  );
}

function NodeRows({ node: n, receivedAt }: { node: NodeView; receivedAt: number | null }) {
  const now = useNow();
  const serverNow = useServerNow();
  const metrics = useMetrics(n.name);
  // age was measured by the controller when the overview was built; add the time since then
  const age = n.age == null ? null : n.age + (receivedAt ? (now - receivedAt) / 1000 : 0);
  const state: { kind: Kind; text: string } = n.online
    ? { kind: "ok", text: "up" }
    : n.age == null
      ? { kind: "nodata", text: "no report yet" }
      : { kind: "offline", text: "offline" };
  const stale = !n.online;
  const m = n.metrics ?? {};
  const services = Object.entries(n.services);

  return (
    <tbody className={`nodes__node ${stale ? "is-offline" : ""}`}>
      <tr className="nodes__main">
        <th scope="row" className="nodes__name">
          <span className="mono">{n.name}</span>
          {n.ip && <span className="nodes__ip mono">{n.ip}</span>}
        </th>
        <td data-label="State">
          <StatusMark kind={state.kind}>{state.text}</StatusMark>
        </td>
        <td className="num live-value" data-label="Last report">
          {age == null ? "never" : age < 1 ? "just now" : `${dur(age, { precise: false })} ago`}
        </td>
        <Meter label="CPU" value={m.cpu} stale={stale} />
        <Meter label="Memory" value={m.mem} stale={stale} />
        <Meter label="Disk" value={m.disk} stale={stale} />
        <td className="nodes__trend" data-label="Last 15 min">
          <TrendChart node={n.name} points={metrics.points} nowMs={serverNow} />
        </td>
      </tr>
      <tr className="nodes__detail">
        <td colSpan={7}>
          {/* Services come from the agent's report, so an offline node's are only its last known state.
              HTTP checks are the controller's own probes and stay live. */}
          <span className="nodes__group nodes__group--services">
            <span className="nodes__group-label">Services</span>
            {stale && age != null && (
              <span className="nodes__stale-note">last known state, from the report at {clock(serverNow - age * 1000)}:</span>
            )}
            {services.length === 0 ? (
              <StatusMark kind="nodata">none configured</StatusMark>
            ) : (
              services.map(([name, s]) => <ServiceItem key={name} name={name} s={s} />)
            )}
          </span>
          <span className="nodes__group">
            <span className="nodes__group-label">HTTP checks</span>
            {n.probes.length === 0 ? (
              <StatusMark kind="nodata">none configured</StatusMark>
            ) : (
              n.probes.map((p) => <ProbeItem key={p.name} p={p} />)
            )}
          </span>
        </td>
      </tr>
    </tbody>
  );
}

function Meter({ label, value, stale }: { label: string; value: number | null | undefined; stale: boolean }) {
  if (value == null)
    return (
      <td className="num" data-label={label}>
        <span className="nodes__none">no data</span>
      </td>
    );
  const high = value >= 90;
  return (
    <td className={`num live-value nodes__meter ${high ? "is-high" : ""} ${stale ? "is-stale-val" : ""}`} data-label={label}>
      <span className="nodes__meter-row">
        <span className="nodes__bar" aria-hidden="true">
          <span style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
        </span>
        <span className="nodes__val">
          {high && <span className="sr-only">high, </span>}
          {pct(value)}
        </span>
      </span>
    </td>
  );
}

export function serviceState(s: ServiceState): { kind: Kind; text: string } {
  if (!s || !s.active) return { kind: "nodata", text: "no data" };
  if (s.active === "active") return { kind: "ok", text: s.sub && s.sub !== "running" ? `active (${s.sub})` : "active" };
  if (s.active === "failed") {
    const why =
      s.result === "signal"
        ? `killed, signal ${s.exec_main_status ?? "?"}`
        : s.result === "exit-code"
          ? `exit ${s.exec_main_status ?? "?"}`
          : s.result && s.result !== "success"
            ? s.result
            : "";
    return { kind: "fail", text: why ? `failed (${why})` : "failed" };
  }
  if (s.active === "inactive") return { kind: "attn", text: s.result === "success" ? "inactive (stopped)" : `inactive (${s.result ?? s.sub})` };
  if (s.active === "activating" || s.active === "deactivating" || s.active === "reloading") return { kind: "progress", text: s.active };
  return { kind: "attn", text: s.active };
}

function ServiceItem({ name, s }: { name: string; s: ServiceState }) {
  const st = serviceState(s);
  return (
    <span className="nodes__item">
      <span className="mono nodes__item-name">{name}</span> <StatusMark kind={st.kind}>{st.text}</StatusMark>
    </span>
  );
}

export function probeState(p: Probe): { kind: Kind; text: string } {
  if (p.ok == null) return { kind: "nodata", text: p.text && p.text !== "pending" ? p.text : "pending" };
  const lat = p.latency != null ? `, ${p.latency} ms` : "";
  return p.ok ? { kind: "ok", text: `${p.text}${lat}` } : { kind: "fail", text: `${p.text}${lat}` };
}

function ProbeItem({ p }: { p: Probe }) {
  const st = probeState(p);
  return (
    <span className="nodes__item" title={p.url}>
      <span className="mono nodes__item-name">{p.name}</span> <StatusMark kind={st.kind}>{st.text}</StatusMark>
    </span>
  );
}
