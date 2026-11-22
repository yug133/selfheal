import { useSyncExternalStore } from "react";

const q = typeof window !== "undefined" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;

export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (cb) => {
      q?.addEventListener("change", cb);
      return () => q?.removeEventListener("change", cb);
    },
    () => !!q?.matches,
  );
}
