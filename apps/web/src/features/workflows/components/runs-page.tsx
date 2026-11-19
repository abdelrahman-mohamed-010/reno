import { PageHeader } from '@reno/ui';
import { useRunsTable } from '../hooks/use-runs-table';
import { RunsFilters, RunsTable } from './runs-table';

/** Every run in the workspace, newest first, filtered by workflow, status and date. */
export function RunsPage() {
  const table = useRunsTable();
  return <>
    <PageHeader title="Runs" description="Each time a workflow ran: what it was about, how it went, and what it’s waiting on you for. Runs are kept for 8 days."/>
    <div className="grid gap-(--space-5)">
      <RunsFilters table={table} showWorkflow/>
      <RunsTable table={table} showWorkflow empty="When a workflow’s trigger happens, its run shows up here."/>
    </div>
  </>;
}
