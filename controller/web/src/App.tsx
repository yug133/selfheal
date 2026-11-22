import { useEffect } from "react";
import { Announcer } from "./components/Announcer";
import { ConnectionBanner, TopBar } from "./components/TopBar";
import { match, usePath } from "./lib/router";
import { IncidentPage } from "./pages/IncidentPage";
import { NotFound } from "./pages/NotFound";
import { OverviewPage } from "./pages/OverviewPage";

export function App() {
  const path = usePath();
  const route = match(path);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [path]);

  return (
    <>
      <TopBar />
      <ConnectionBanner />
      <Announcer />
      {route.name === "overview" && <OverviewPage />}
      {route.name === "incident" && <IncidentPage key={route.id} id={route.id} />}
      {route.name === "notfound" && <NotFound path={route.path} />}
    </>
  );
}
