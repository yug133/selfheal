import { clock, dur } from "../lib/format";
import type { Kind } from "../lib/incident";
import { useLive, useNow } from "../lib/live";
import { Link } from "../lib/router";
import { useTheme, type ThemeChoice } from "../lib/theme";
import { StatusMark } from "./StatusMark";
import "./TopBar.css";

export function TopBar() {
  const live = useLive();
  const now = useNow();
  const [theme, setTheme] = useTheme();
  const ov = live.overview;
  const age = live.receivedAt ? (now - live.receivedAt) / 1000 : null;
  const ageText = age == null ? "" : age < 1.5 ? "just now" : `${dur(age, { precise: false })} ago`;

  const stale = live.conn === "reconnecting" || live.conn === "unreachable";

  let kind: Kind;
  let text: string;
  switch (live.conn) {
    case "live":
      kind = "ok";
      text = `Live, updated ${ageText}`;
      break;
    case "reconnecting":
      kind = "attn";
      text = `Reconnecting. Checking every 3 s, data from ${ageText}`;
      break;
    case "unreachable":
      kind = "fail";
      text = ov ? `Controller unreachable. Data from ${ageText}` : "Controller unreachable";
      break;
    default:
      kind = "nodata";
      text = "Connecting to the controller…";
  }

  return (
    <header className="topbar">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className="topbar__brand">
        <Link href="/" className="topbar__name">
          Selfheal
        </Link>
        <span className="topbar__host mono">{window.location.host}</span>
      </div>
      <p className="topbar__conn" role="status" aria-live="off">
        <StatusMark kind={kind}>{text}</StatusMark>
      </p>
      {ov && (
        // Not live: the count is only as recent as the last data, so it is muted and dated.
        <p className={`topbar__nodes ${stale ? "is-stale" : ""}`}>
          {ov.online} of {ov.nodes.length} nodes reporting
          {stale && live.receivedAt ? ` (as of ${clock(live.receivedAt)})` : ""}
        </p>
      )}
      <ThemeSwitch value={theme} onChange={setTheme} />
    </header>
  );
}

/** Shown under the top bar whenever the screen could be stale, so it never goes stale silently. */
export function ConnectionBanner() {
  const live = useLive();
  const now = useNow();
  if (live.conn !== "unreachable" && live.conn !== "reconnecting") return null;
  const age = live.receivedAt ? (now - live.receivedAt) / 1000 : null;
  if (live.conn === "reconnecting") {
    return (
      <div className="banner banner--attn" role="status">
        The live stream dropped at {clock(live.connSince)}. Checking the controller every 3 s until it returns.
        {age != null ? ` Data shown is from ${clock(live.receivedAt!)}.` : ""}
      </div>
    );
  }
  return (
    <div className="banner banner--fail" role="alert">
      <strong>Can't reach the controller since {clock(live.connSince)}.</strong>{" "}
      {live.overview
        ? `Everything below is from ${clock(live.receivedAt!)}, ${dur(age ?? 0, { precise: false })} ago, and may be out of date.`
        : "No data has been received yet."}{" "}
      Retrying every 3 s. Check that the controller is running (<code>./run.sh</code>) and listening on {window.location.host}.
    </div>
  );
}

function ThemeSwitch({ value, onChange }: { value: ThemeChoice; onChange: (t: ThemeChoice) => void }) {
  const opts: [ThemeChoice, string][] = [
    ["system", "System"],
    ["light", "Light"],
    ["dark", "Dark"],
  ];
  return (
    <fieldset className="theme">
      <legend className="sr-only">Theme</legend>
      {opts.map(([v, label]) => (
        <label key={v} className={`theme__opt ${value === v ? "is-on" : ""}`}>
          <input type="radio" name="theme" value={v} checked={value === v} onChange={() => onChange(v)} />
          {label}
        </label>
      ))}
    </fieldset>
  );
}
