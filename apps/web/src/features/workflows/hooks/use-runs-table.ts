import { useState } from 'react';
import { usePaginatedQuery, useQuery } from 'convex/react';
import type { DateRange } from '@reno/ui';
import { useSearchParams } from 'react-router';
import { api, type Id } from '@/lib/convex';
import { dateFilterKeys, dateRange, dayKey, readDateFilter, type DateFilterValue, type DatePreset } from '@/features/inbox';
import { workflowRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';

export const runStatuses = [
  { value: 'running', label: 'Running' }, { value: 'succeeded', label: 'Succeeded' }, { value: 'failed', label: 'Failed' },
  { value: 'canceled', label: 'Canceled' }, { value: 'skipped', label: 'Skipped' },
] as const;
export type RunStatus = typeof runStatuses[number]['value'];

/** Rows on a page of the runs table. */
export const runsPageSize = 15;

/**
 * Runs in a table, newest first, with filters kept in the address (`workflow`, `status`, and the inbox's date keys),
 * so a filtered view can be shared or reloaded. With `workflowId`, it's that workflow's Runs tab: no workflow filter.
 */
export function useRunsTable({ workflowId }: { workflowId?: Id<'workflows'> } = {}) {
  const { workspaceId } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const chosenWorkflow = workflowId ?? (params.get('workflow') || undefined) as Id<'workflows'> | undefined;
  const status = runStatuses.find(({ value }) => value === params.get('status'))?.value;
  const date = readDateFilter(params);
  const range = dateRange(date);
  const runs = usePaginatedQuery(api.workflows.runs.search,
    { workspaceId, workflowId: chosenWorkflow, status, after: range?.after, before: range?.before }, { initialNumItems: runsPageSize });
  // The page goes back to the first whenever the filters change.
  const filterKey = [workspaceId, chosenWorkflow, status, range?.after, range?.before].join('|');
  const [paging, setPaging] = useState({ key: filterKey, page: 0 });
  const more = runs.status === 'CanLoadMore' || runs.status === 'LoadingMore';
  // Runs can go away (after 15 days) while you look at a later page: stay on the last page there is.
  const lastPage = Math.max(0, Math.ceil(runs.results.length / runsPageSize) - 1);
  const chosenPage = paging.key === filterKey ? paging.page : 0;
  const page = more ? chosenPage : Math.min(chosenPage, lastPage);
  const start = page * runsPageSize;
  const loadedPast = runs.results.length > start + runsPageSize;
  const workflows = useQuery(api.workflows.manage.list, workflowId ? 'skip' : { workspaceId });
  const update = (change: (next: URLSearchParams) => void) => setParams((current) => {
    const next = new URLSearchParams(current);
    change(next);
    return next;
  }, { replace: true });
  const set = (key: string, value?: string) => update((next) => { if (value) next.set(key, value); else next.delete(key); });
  const setDateValue = (value?: DateFilterValue) => update((next) => {
    for (const key of dateFilterKeys) next.delete(key);
    if (value && 'preset' in value) next.set('when', value.preset);
    else if (value) { next.set('from', value.from); next.set('to', value.to); }
  });
  return {
    runs: runs.results.slice(start, start + runsPageSize),
    loading: runs.status === 'LoadingFirstPage' || (runs.status === 'LoadingMore' && runs.results.length <= start),
    pager: {
      from: Math.min(start + 1, runs.results.length), to: Math.min(start + runsPageSize, runs.results.length),
      total: more ? undefined : runs.results.length, shown: page > 0 || loadedPast || more,
      previous: page > 0 ? () => setPaging({ key: filterKey, page: page - 1 }) : undefined,
      next: loadedPast || runs.status === 'CanLoadMore' ? () => {
        if (!loadedPast && runs.status === 'CanLoadMore') runs.loadMore(runsPageSize);
        setPaging({ key: filterKey, page: page + 1 });
      } : undefined,
    },
    /** The chosen dates on the calendar, for a quick range too. */
    dateSelection: range ? { from: new Date(range.after), to: new Date(range.before - 1) } satisfies DateRange : undefined,
    datePreset: date && 'preset' in date ? date.preset : undefined,
    workflows: workflows ?? [], filters: { workflow: workflowId ? undefined : chosenWorkflow, status, date },
    filtered: Boolean((!workflowId && chosenWorkflow) || status || date),
    setWorkflow: (value?: string) => set('workflow', value),
    setStatus: (value?: string) => set('status', value),
    setPreset: (preset?: string) => setDateValue(preset ? { preset: preset as DatePreset } : undefined),
    setRange: (picked?: DateRange) => setDateValue(picked?.from ? { from: dayKey(picked.from), to: dayKey(picked.to ?? picked.from) } : undefined),
    clear: () => update((next) => { for (const key of ['workflow', 'status', ...dateFilterKeys]) next.delete(key); }),
    runHref: (run: { workflowId: string; id: string }) => workspaceHref(workflowRoutes.run(run.workflowId, run.id), workspaceId),
  };
}
