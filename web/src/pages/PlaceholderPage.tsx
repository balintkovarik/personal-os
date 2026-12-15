import { EmptyState, LargeTitle, Page, TopBar } from "../ui/layout";
import { TabBar } from "../ui/TabBar";

export function PlaceholderPage({ title, note }: { title: string; note: string }) {
  return (
    <Page>
      <TopBar />
      <LargeTitle>{title}</LargeTitle>
      <EmptyState title="Coming soon">{note}</EmptyState>
      <TabBar />
    </Page>
  );
}
