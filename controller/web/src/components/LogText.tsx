// Real nginx/systemd output: monospace, wrapped, selectable. Long output is folded with a toggle.
import { useState } from "react";
import "./LogText.css";

export function LogText({ text, maxLines = 8, className = "" }: { text: string; maxLines?: number; className?: string }) {
  const lines = text.replace(/\s+$/, "").split("\n");
  const [open, setOpen] = useState(false);
  const long = lines.length > maxLines || text.length > maxLines * 160;
  const shown = !long || open ? text : lines.slice(0, maxLines).join("\n").slice(0, maxLines * 160);
  return (
    <div className={`log ${className}`}>
      <pre className="log__pre mono">{shown}</pre>
      {long && (
        <button type="button" className="linklike log__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Show less" : `Show all ${lines.length} ${lines.length === 1 ? "line" : "lines"} (${text.length} characters)`}
        </button>
      )}
    </div>
  );
}
