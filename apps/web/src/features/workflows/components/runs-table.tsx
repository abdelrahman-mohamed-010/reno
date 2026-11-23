import { Link } from 'react-router';
import {
  Button, CellText, CheckboxOption, DataTable, DateRangePicker, Empty, FilterPopover, Hint, Icon, RunBadge, TableCell, TableHead, TablePager, TableRow,
  type Column, type RunBadgeState,
} from '@reno/ui';
import { dateLabel, datePresets } from '@/features/inbox';
import { fullWhenOf, weekStartsOn, whenOf } from '@/lib/format';
import type { useRunsTable } from '../hooks/use-runs-table';
import { runStatuses } from '../hooks/use-runs-table';
import { waitingTitle } from './pending-changes';
import { RunsTableSkeleton } from './skeletons';

type Table = ReturnType<typeof useRunsTable>;
type Run = Pick<Table['runs'][number], 'status' | 'waiting' | 'at' | 'finishedAt'>;

/** A run's badge: what it's doing, or waiting on you for. */
export function runBadge(run: Run): { state: RunBadgeState; label: string } {
  if (run.status === 'running' && run.waiting.some(({ kind }) => kind === 'approval')) return { state: 'waiting', label: 'Needs your answer' };
  if (run.status === 'running' && run.waiting.length) return { state: 'waiting', label: 'Cancel window' };
  return { state: run.status, label: runStatuses.find(({ value }) => value === run.status)!.label };
}

/** How long a run took: "4 s", "12 min", "3 h". Nothing while it runs. */
export function runTook(run: Run) {
  if (!run.finishedAt) return '—';
  const seconds = Math.max(0, Math.round((run.finishedAt - run.at) / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
}

/** The line under what happened: what it waits on you for, why it ended, or what it changed. */
const detail = (run: Table['runs'][number]) => run.waiting[0] ? waitingTitle(run.waiting[0])
  : run.note ?? (run.changes ? `${run.changes} change${run.changes === 1 ? '' : 's'} made` : undefined);

export function RunsTable({ table, showWorkflow, empty }: { table: Table; showWorkflow: boolean; empty: string }) {
  const { runs, pager } = table;
  const columns: Column[] = [
    ...showWorkflow ? [{ label: 'Workflow', width: 'fit' as const }] : [], { label: 'Status', width: 'fit' }, { label: 'What happened', width: 'fill' },
    { label: 'Started', width: 'fit', hideOnMobile: true }, { label: 'Took', width: 'fit', align: 'end', hideOnMobile: true },
  ];
  if (table.loading) return <RunsTableSkeleton columns={columns} showWorkflow={showWorkflow}/>;
  if (!runs.length) {
    return <div className="wfList"><Empty icon="history" title={table.filtered ? 'No runs match' : 'No runs yet'}
      action={table.filtered ? <Button onClick={table.clear}>Clear filters</Button> : undefined}>{empty}</Empty></div>;
  }
  return <DataTable label="Runs" footer={pager.shown && <TablePager label="Runs" from={pager.from} to={pager.to} total={pager.total}
    onPrevious={pager.previous} onNext={pager.next}/>}>
    <TableHead columns={columns}/>
    <tbody>
      {runs.map((run) => {
        const badge = runBadge(run);
        return <TableRow key={run.id}>
          {showWorkflow && <TableCell><span className="block w-max max-w-48"><CellText main={run.workflowName}/></span></TableCell>}
          <TableCell><RunBadge state={badge.state} label={badge.label}/></TableCell>
          <TableCell className="max-w-0">
            <Link className="uiRowLink" to={table.runHref(run)} aria-label={`${run.title}, ${badge.label}`}><CellText main={run.title} sub={detail(run)}/></Link>
          </TableCell>
          <TableCell hideOnMobile>
            <Hint label={fullWhenOf(run.at)}><time data-raise dateTime={new Date(run.at).toISOString()}>{whenOf(run.at)}</time></Hint>
          </TableCell>
          <TableCell align="end" hideOnMobile>{runTook(run)}</TableCell>
        </TableRow>;
      })}
    </tbody>
  </DataTable>;
}

/** Filters above the table: workflow (on the Runs page), status and date. */
export function RunsFilters({ table, showWorkflow }: { table: Table; showWorkflow: boolean }) {
  const { filters } = table;
  const workflowName = table.workflows.find(({ id }) => id === filters.workflow)?.name;
  const statusLabel = runStatuses.find(({ value }) => value === filters.status)?.label;
  return <div className="flex flex-wrap items-center gap-(--space-2)" role="group" aria-label="Filter runs">
    {showWorkflow && <FilterPopover label="Workflow" triggerIcon="workflow" count={filters.workflow ? 1 : 0} first={workflowName} onClear={() => table.setWorkflow()}>
      <div className="uiScroll grid max-h-72 overflow-y-auto p-(--space-2)">
        {table.workflows.length ? table.workflows.map((workflow) => <CheckboxOption key={workflow.id} icon={null} label={workflow.name} checked={filters.workflow === workflow.id}
          onChange={(checked) => table.setWorkflow(checked ? workflow.id : undefined)}/>)
          : <p className="p-(--space-3) text-sm text-ink-3">No workflows yet.</p>}
      </div>
    </FilterPopover>}
    <FilterPopover label="Status" triggerIcon="checks" count={filters.status ? 1 : 0} first={statusLabel} onClear={() => table.setStatus()}>
      <div className="grid p-(--space-2)">
        {runStatuses.map((status) => <CheckboxOption key={status.value} icon={null} label={status.label} checked={filters.status === status.value}
          onChange={(checked) => table.setStatus(checked ? status.value : undefined)}/>)}
      </div>
    </FilterPopover>
    <FilterPopover label="Date" triggerIcon="calendar" wide count={filters.date ? 1 : 0} first={filters.date && dateLabel(filters.date)} onClear={() => table.setPreset()}>
      <DateRangePicker presets={datePresets} preset={table.datePreset} selected={table.dateSelection} onPreset={table.setPreset} onRange={table.setRange}
        weekStartsOn={weekStartsOn()}/>
    </FilterPopover>
    {table.filtered && <Button size="sm" variant="ghost" onClick={table.clear}><Icon name="x" size={12}/>Clear filters</Button>}
  </div>;
}
