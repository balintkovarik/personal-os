import { ChevronLeft } from "lucide-react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useExercises, useWorkouts } from "../../app/hooks";
import { Button, IconButton } from "../../ui/controls";
import { EmptyState, LargeTitle, Page, TopBar } from "../../ui/layout";
import { ExerciseInsights, type InsightTab } from "./Insights";

export function ExercisePage() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const exercises = useExercises();
  const workouts = useWorkouts();
  const ex = exercises.get(id);
  const back = <IconButton icon={ChevronLeft} label="Back" onClick={() => navigate(-1)} />;
  if (!workouts) return <Page tabs={false}><TopBar start={back} /></Page>;
  if (!ex) return <Page tabs={false}><TopBar start={back} /><EmptyState title="Exercise not found" /></Page>;
  return (
    <Page tabs={false}>
      <TopBar start={back} end={<Button size="sm" variant="secondary" onClick={() => navigate(`/exercises/${ex.id}/edit`)}>Edit</Button>} />
      <LargeTitle>{ex.name}</LargeTitle>
      <ExerciseInsights exercise={ex} workouts={workouts} initial={(params.get("tab") as InsightTab) ?? "history"} onOpenWorkout={(wid) => navigate(`/workout/${wid}`)} />
    </Page>
  );
}
