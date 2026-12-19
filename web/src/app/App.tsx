import { useEffect } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { startSync, useSyncStatus } from "../data/sync";
import { DesignPage } from "../pages/DesignPage";
import { CategoriesPage } from "../pages/exercise/CategoriesPage";
import { ExerciseEditPage } from "../pages/exercise/ExerciseEditPage";
import { ExercisePage } from "../pages/exercise/ExercisePage";
import { ExercisesPage } from "../pages/exercise/ExercisesPage";
import { LoginPage } from "../pages/LoginPage";
import { LogPage } from "../pages/LogPage";
import { ProfilePage } from "../pages/ProfilePage";
import { RunNewPage } from "../pages/running/RunNewPage";
import { RunPage } from "../pages/running/RunPage";
import { RunPlanPage } from "../pages/running/RunPlanPage";
import { RoutinePage } from "../pages/routines/RoutinePage";
import { RoutinesPage } from "../pages/routines/RoutinesPage";
import { SettingsPage } from "../pages/SettingsPage";
import { StatsPage } from "../pages/stats/StatsPage";
import { ToolsPage } from "../pages/ToolsPage";
import { WorkoutPage } from "../pages/workout/WorkoutPage";
import { RestTimerProvider } from "./restTimer";
import { useTheme } from "./theme";

export function App() {
  useTheme(); // applies the saved choice
  const { state } = useSyncStatus();
  useEffect(() => startSync(), []);

  // On the server, signing in is required; without a server the app works on this device only.
  if (state === "signedOut") return <LoginPage />;

  return (
    <RestTimerProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<LogPage />} />
          <Route path="/workout/:id" element={<WorkoutPage />} />
          <Route path="/routines" element={<RoutinesPage />} />
          <Route path="/routine/:id" element={<RoutinePage />} />
          <Route path="/run-plan/:id" element={<RunPlanPage />} />
          <Route path="/run/:id" element={<RunPage />} />
          <Route path="/runs/new" element={<RunNewPage />} />
          <Route path="/stats" element={<StatsPage />} />
          <Route path="/exercise/:id" element={<ExercisePage />} />
          <Route path="/exercises" element={<ExercisesPage />} />
          <Route path="/exercises/:id/edit" element={<ExerciseEditPage />} />
          <Route path="/categories" element={<CategoriesPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/tools" element={<ToolsPage />} />
          <Route path="/design" element={<DesignPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </RestTimerProvider>
  );
}
