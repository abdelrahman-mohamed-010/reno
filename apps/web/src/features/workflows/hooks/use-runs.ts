import { useState } from 'react';
import { useAction, useMutation, useQuery } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { workflowRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';

/** One run step by step, with what it waits on you for, Stop, and a way to reverse what can be reversed. */
export function useRunDetail(workflowId: Id<'workflows'>, runId: Id<'workflowRuns'>) {
  const { workspaceId, toast } = useWorkspace();
  const detail = useQuery(api.workflows.runs.detail, { workspaceId, runId });
  const cancel = useMutation(api.workflows.runs.cancel);
  const reopen = useAction(api.workflows.runs.reopen);
  const [busy, setBusy] = useState(false);
  async function guard(task: () => Promise<void>) {
    setBusy(true);
    try { await task(); } catch (error) { toast(readableError(error)); } finally { setBusy(false); }
  }
  return {
    detail, busy,
    backHref: workspaceHref(workflowRoutes.runs(workflowId), workspaceId),
    canvasHref: workspaceHref(`${workflowRoutes.editor(workflowId)}?run=${encodeURIComponent(runId)}`, workspaceId),
    actionHref: (actionId: string) => workspaceHref(`/actions/${encodeURIComponent(actionId)}`, workspaceId),
    waiting: useWaitingActions(workspaceId),
    stop: () => guard(async () => { await cancel({ workspaceId, runId }); toast('Stopped. Nothing else in this run will happen.'); }),
    reopen: (index: number) => guard(async () => {
      const { note } = await reopen({ workspaceId, runId, index });
      toast(note ?? 'Pull request reopened');
    }),
    copy: (text: string) => guard(async () => { await navigator.clipboard.writeText(text); toast('Copied the removed text'); }),
  };
}

/** Something a run waits on you for: a change in its cancel window, or an "Ask me first" question. */
export type WaitingEntry = FunctionReturnType<typeof api.workflows.runs.pending>[number]['waiting'][number];

/** Canceling one waiting change, and answering a question, with a note saying what happens next. */
export function useWaitingActions(workspaceId?: Id<'workspaces'>) {
  const { toast } = useWorkspace();
  const cancel = useMutation(api.workflows.runs.cancel);
  const answer = useMutation(api.workflows.runs.answer);
  const [busy, setBusy] = useState(false);
  async function guard(task: () => Promise<unknown>, done: string) {
    setBusy(true);
    try { await task(); toast(done); } catch (error) { toast(readableError(error)); } finally { setBusy(false); }
  }
  return {
    busy,
    cancel: (runId: Id<'workflowRuns'>, nodeId: string) => void guard(() => cancel({ workspaceId, runId, nodeId }), 'Canceled. That change won’t happen.'),
    answer: (runId: Id<'workflowRuns'>, nodeId: string, approve: boolean) => void guard(() => answer({ workspaceId, runId, nodeId, approve }),
      approve ? 'Approved. The workflow goes ahead.' : 'Declined. The workflow won’t go ahead with it.'),
  };
}

/** What workflows are about to do to one item, or are asking you about it, for its card in the inbox. */
export function usePendingChanges(actionId: string, workspaceId?: Id<'workspaces'>) {
  const pending = useQuery(api.workflows.runs.pending, { workspaceId, actionId });
  return { pending: pending ?? [], ...useWaitingActions(workspaceId) };
}
