import { useEffect, useState } from 'react';
import { useAction } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import type { Action } from '@reno/core';
import { api } from '@/lib/convex';
import { useWorkspace } from '@/lib/workspace';

export type LinearIssue = FunctionReturnType<typeof api.inbox.linearIssue.read>;

const issueKey = /^[A-Z][A-Z0-9]*-\d+$/i;
/** Moving quickly through the list reads only the item the person stops on. */
const settle = 250;

/** The Linear issue an item created or updated (ENG-14), when the item names it and the write went through. */
export function linearIssueKey(item?: Pick<Action, 'app' | 'type' | 'result' | 'refs'>) {
  if (item?.app !== 'linear' || (item.type !== 'issue_create' && item.type !== 'issue_update') || item.result === 'error') return undefined;
  return item.refs.issue && issueKey.test(item.refs.issue) ? item.refs.issue.toUpperCase() : undefined;
}

/**
 * The issue as it is in Linear now (status, priority, labels, assignee, team), read when the item is shown, with Linear
 * connected. What was read before shows at once while it's read again. Nothing shows when it can't be read: the row is
 * extra, and the connect nudge already says when Linear isn't connected.
 */
export function useLinearIssue(item: Action | undefined, connected: boolean) {
  const { workspaceId } = useWorkspace();
  const read = useAction(api.inbox.linearIssue.read);
  const key = connected ? linearIssueKey(item) : undefined;
  const id = key && item ? item.id : undefined;
  const [issues, setIssues] = useState<Record<string, { data?: LinearIssue; failed?: boolean }>>({});

  useEffect(() => {
    if (!id) return;
    const timer = setTimeout(() => {
      read({ workspaceId, actionId: id }).then(
        (data) => setIssues((before) => ({ ...before, [id]: { data } })),
        () => setIssues((before) => ({ ...before, [id]: { ...before[id], failed: true } })));
    }, settle);
    return () => clearTimeout(timer);
  }, [id, workspaceId, read]);

  const entry = id ? issues[id] : undefined;
  return { key, issue: entry?.data, loading: Boolean(id && !entry) };
}
