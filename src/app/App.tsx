import { BrowserRouter, Route, Routes } from "react-router-dom";
import { AppShell } from "./AppShell";
import { HomePage } from "../features/projects/HomePage";
import { ProjectFilesPage } from "../features/projects/ProjectFilesPage";
import { BoardPage } from "../features/board/BoardPage";
import { ProjectArchivePage } from "../features/archive/ProjectArchivePage";
import { InsightsPage } from "../features/insights/InsightsPage";
import { SettingsPage } from "../features/settings/SettingsPage";

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AppShell />}>
          <Route path="/" element={<HomePage />} />
          <Route path="/project/:projectId" element={<BoardPage />} />
          <Route path="/project/:projectId/files" element={<ProjectFilesPage />} />
          <Route path="/project/:projectId/archive" element={<ProjectArchivePage />} />
          <Route path="/insights" element={<InsightsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
