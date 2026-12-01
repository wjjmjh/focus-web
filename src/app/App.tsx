import { lazy, Suspense } from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { AppShell } from "./AppShell";
import { HomePage } from "../features/projects/HomePage";
import { BoardPage } from "../features/board/BoardPage";

// Secondary routes load on demand (P01): the boot-critical bundle carries
// only the home and board surfaces. Budget: keep the main chunk under
// Vite's 500 kB warning - treat a new warning as a regression.
const ProjectFilesPage = lazy(() =>
  import("../features/projects/ProjectFilesPage").then((m) => ({ default: m.ProjectFilesPage })),
);
const ProjectArchivePage = lazy(() =>
  import("../features/archive/ProjectArchivePage").then((m) => ({ default: m.ProjectArchivePage })),
);
const TodayPage = lazy(() =>
  import("../features/today/TodayPage").then((m) => ({ default: m.TodayPage })),
);
const InsightsPage = lazy(() =>
  import("../features/insights/InsightsPage").then((m) => ({ default: m.InsightsPage })),
);
const SettingsPage = lazy(() =>
  import("../features/settings/SettingsPage").then((m) => ({ default: m.SettingsPage })),
);

function RouteFallback() {
  return <div className="p-8 text-sm text-zinc-500">Loading…</div>;
}
import { Link } from "react-router-dom";

function NotFoundPage() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <h1 className="text-xl font-semibold text-zinc-100">This page does not exist</h1>
      <p className="text-sm text-zinc-500">The link may be old, or the project was deleted.</p>
      <Link
        to="/"
        className="rounded-lg bg-white px-4 py-1.5 text-sm font-medium text-zinc-900 hover:bg-zinc-300"
      >
        Back to projects
      </Link>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<RouteFallback />}>
      <Routes>
        <Route element={<AppShell />}>
          <Route path="/" element={<HomePage />} />
          <Route path="/project/:projectId" element={<BoardPage />} />
          <Route path="/project/:projectId/files" element={<ProjectFilesPage />} />
          <Route path="/project/:projectId/archive" element={<ProjectArchivePage />} />
          <Route path="/today" element={<TodayPage />} />
          <Route path="/insights" element={<InsightsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
