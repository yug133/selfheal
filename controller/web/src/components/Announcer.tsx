// Polite live region: announces new incidents and state changes once, without stealing focus.
import { useEffect, useRef, useState } from "react";
import { between, dur } from "../lib/format";
import { headline, statusWords } from "../lib/incident";
import { useLive } from "../lib/live";
import type { Incident } from "../lib/types";

export function Announcer() {
  const { overview } = useLive();
  const prev = useRef<Map<number, Incident> | null>(null);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    if (!overview) return;
    const cur = new Map(overview.active.map((i) => [i.id, i]));
    const before = prev.current;
    prev.current = cur;
    if (!before) return; // first load: nothing is "new"
    const out: string[] = [];
    for (const i of overview.active) {
      const old = before.get(i.id);
      if (!old) out.push(`New incident ${i.id}: ${headline(i)}. ${statusWords(i)}.`);
      else if (old.status !== i.status) out.push(`Incident ${i.id} is now ${statusWords(i).toLowerCase()}.`);
    }
    for (const [id] of before) {
      if (!cur.has(id)) {
        const r = overview.recent.find((x) => x.id === id);
        if (r)
          out.push(
            `Incident ${id} resolved${r.verified_at ? `, verified healthy ${dur(between(r.first_bad_at, r.verified_at))} after it was first seen failing` : ""}.`,
          );
      }
    }
    if (out.length) setMsg(out.join(" "));
  }, [overview]);

  return (
    <div className="sr-only" aria-live="polite" aria-atomic="true">
      {msg}
    </div>
  );
}
