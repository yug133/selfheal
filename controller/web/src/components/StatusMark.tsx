// Every status is shown as shape + word, never colour alone (greyscale print, colour-blind viewers).
//   ok        solid square        regular weight
//   nodata    dashed hollow square italic
//   offline   circle with a slash bold
//   progress  half-filled circle  medium
//   attn      solid diamond       semibold
//   fail      solid triangle      bold
import type { ReactNode } from "react";
import type { Kind } from "../lib/incident";
import "./StatusMark.css";

export function Shape({ kind, size = 10 }: { kind: Kind; size?: number }) {
  const s = size;
  return (
    <svg className={`shape shape--${kind}`} width={s} height={s} viewBox="0 0 10 10" aria-hidden="true" focusable="false">
      {kind === "ok" && <rect x="1.5" y="1.5" width="7" height="7" />}
      {kind === "nodata" && <rect x="1.5" y="1.5" width="7" height="7" fill="none" strokeWidth="1.2" strokeDasharray="2 1.5" />}
      {kind === "offline" && (
        <>
          <circle cx="5" cy="5" r="3.9" fill="none" strokeWidth="1.5" />
          <line x1="2.3" y1="7.7" x2="7.7" y2="2.3" strokeWidth="1.5" />
        </>
      )}
      {kind === "progress" && (
        <>
          <circle cx="5" cy="5" r="3.9" fill="none" strokeWidth="1.4" />
          <path d="M5 1.1 A3.9 3.9 0 0 1 5 8.9 Z" />
        </>
      )}
      {kind === "attn" && <path d="M5 0.6 L9.4 5 L5 9.4 L0.6 5 Z" />}
      {kind === "fail" && <path d="M5 0.8 L9.6 9.2 L0.4 9.2 Z" />}
    </svg>
  );
}

export function StatusMark({
  kind,
  children,
  size,
  className = "",
}: {
  kind: Kind;
  children: ReactNode;
  size?: "sm" | "lg";
  className?: string;
}) {
  return (
    <span className={`mark mark--${kind} ${size === "lg" ? "mark--lg" : ""} ${className}`}>
      <Shape kind={kind} size={size === "lg" ? 13 : 10} />
      <span className="mark__text">{children}</span>
    </span>
  );
}
