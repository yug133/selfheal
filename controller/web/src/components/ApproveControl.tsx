// Approve / Retry once, with an inline confirmation (never window.confirm). The confirmation text is
// built from the incident's own data (lib/incident.ts approvalCopy).
import { useEffect, useId, useRef, useState } from "react";
import { approve } from "../lib/api";
import { refreshNow } from "../lib/live";
import { clock } from "../lib/format";
import { approvalCopy, canApprove } from "../lib/incident";
import type { Incident, Job } from "../lib/types";
import "./ApproveControl.css";

type Phase =
  | { at: "idle" }
  | { at: "confirm" }
  | { at: "sending" }
  | { at: "done"; when: number; text: string }
  | { at: "failed"; text: string; detail?: string };

export function ApproveControl({ incident, jobs, align = "end" }: { incident: Incident; jobs: Job[]; align?: "start" | "end" }) {
  const [phase, setPhase] = useState<Phase>({ at: "idle" });
  const trigger = useRef<HTMLButtonElement>(null);
  const confirmBtn = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const id = useId();
  const copy = approvalCopy(incident, jobs);
  const allowed = canApprove(incident);

  useEffect(() => {
    if (phase.at === "confirm") confirmBtn.current?.focus();
    if (phase.at === "idle" && restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus();
    }
  }, [phase.at]);

  const cancel = () => {
    restoreFocus.current = true;
    setPhase({ at: "idle" });
  };

  const send = async () => {
    setPhase({ at: "sending" });
    const r = await approve(incident.id);
    if (r.ok) {
      setPhase({ at: "done", when: Date.now(), text: copy.done });
    } else if (r.status == null) {
      setPhase({
        at: "failed",
        text: "The request did not reach the controller, or its answer was lost. Check the incident's state before trying again.",
      });
    } else if (r.status === 409) {
      // The incident moved on (resolved, retried, or approved elsewhere) between render and click.
      const refreshed = await refreshNow();
      setPhase({
        at: "failed",
        text: refreshed
          ? "This incident changed while you were looking (it is no longer waiting for a person). The page has been refreshed."
          : "This incident changed while you were looking (it is no longer waiting for a person). Reload the page to see its current state.",
        detail: `Controller: ${r.message} (HTTP ${r.status})`,
      });
    } else {
      setPhase({ at: "failed", text: "The controller refused the request.", detail: `Controller: ${r.message} (HTTP ${r.status})` });
    }
  };

  if (phase.at === "done") {
    return (
      <p className="approve__result" role="status">
        {phase.text} Sent at {clock(phase.when)}.
      </p>
    );
  }
  if (!allowed && phase.at !== "failed") return null;

  if (phase.at === "confirm" || phase.at === "sending") {
    const busy = phase.at === "sending";
    return (
      <div className="approve__confirm" role="group" aria-labelledby={`${id}-lead`} onKeyDown={(e) => e.key === "Escape" && !busy && cancel()}>
        <p id={`${id}-lead`}>{copy.lead}</p>
        {copy.quote && (
          <figure className="approve__quote">
            <pre className="mono">{copy.quote.text}</pre>
            <figcaption>{copy.quote.source}</figcaption>
          </figure>
        )}
        <p>{copy.after}</p>
        <div className="approve__buttons">
          <button ref={confirmBtn} type="button" className="btn btn--primary" onClick={send} disabled={busy}>
            {busy ? "Sending…" : copy.label}
          </button>
          <button type="button" className="btn" onClick={cancel} disabled={busy}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={`approve approve--${align}`}>
      {allowed && (
        <button ref={trigger} type="button" className="btn btn--primary" onClick={() => setPhase({ at: "confirm" })}>
          {copy.label}
        </button>
      )}
      {phase.at === "failed" && (
        <p className="approve__error" role="alert">
          {phase.text}
          {phase.detail && <span className="approve__error-code">{phase.detail}</span>}
        </p>
      )}
    </div>
  );
}
