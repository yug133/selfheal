import { Link } from "../lib/router";
import "./pages.css";

export function NotFound({ path }: { path: string }) {
  return (
    <main id="main" className="page notfound" tabIndex={-1}>
      <h1 className="notfound__title">Nothing at {path}</h1>
      <p>
        This dashboard has two pages: the <Link href="/">incidents and nodes screen</Link>, and one page per incident at{" "}
        <code>/incidents/&lt;number&gt;</code>.
      </p>
    </main>
  );
}
