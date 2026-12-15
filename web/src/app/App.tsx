import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { DesignPage } from "../pages/DesignPage";
import { LogPage } from "../pages/LogPage";
import { PlaceholderPage } from "../pages/PlaceholderPage";
import { ProfilePage } from "../pages/ProfilePage";
import { WorkoutPage } from "../pages/workout/WorkoutPage";
import { RestTimerProvider } from "./restTimer";
import { useTheme } from "./theme";

export function App() {
  useTheme(); // applies the saved choice
  return (
    <RestTimerProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<LogPage />} />
          <Route path="/workout/:id" element={<WorkoutPage />} />
          <Route path="/routines" element={<PlaceholderPage title="Routines" note="Routines are the next step: plan workouts and start them in one tap." />} />
          <Route path="/stats" element={<PlaceholderPage title="Statistics" note="Exercise history, charts and personal records come after routines." />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/design" element={<DesignPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </RestTimerProvider>
  );
}
