// Two routes, History API. Small enough that a router package would be more code than this.
import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from "react";

const EVENT = "selfheal:navigate";

function subscribe(cb: () => void) {
  window.addEventListener("popstate", cb);
  window.addEventListener(EVENT, cb);
  return () => {
    window.removeEventListener("popstate", cb);
    window.removeEventListener(EVENT, cb);
  };
}

export function usePath(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname);
}

export function navigate(to: string) {
  if (to === window.location.pathname) return;
  window.history.pushState(null, "", to);
  window.dispatchEvent(new Event(EVENT));
}

export type Route = { name: "overview" } | { name: "incident"; id: number } | { name: "notfound"; path: string };

export function match(path: string): Route {
  if (path === "/" || path === "") return { name: "overview" };
  const m = /^\/incidents\/(\d+)\/?$/.exec(path);
  if (m) return { name: "incident", id: Number(m[1]) };
  return { name: "notfound", path };
}

/** In-app link: a real <a href>, so it can be opened in a new tab, copied, or followed without JS. */
export function Link({ href, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const handle = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(href);
  };
  return <a href={href} onClick={handle} {...rest} />;
}
