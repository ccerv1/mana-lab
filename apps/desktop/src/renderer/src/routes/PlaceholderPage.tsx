import { EmptyState, PageHeader } from '../components/ui';

export function PlaceholderPage({ title, phase, children }: { title: string; phase: string; children: string }) {
  return (
    <>
      <PageHeader title={title} />
      <EmptyState title={`Coming in ${phase}`}>{children}</EmptyState>
    </>
  );
}
