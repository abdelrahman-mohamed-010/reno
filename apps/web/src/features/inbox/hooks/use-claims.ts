import { useAction, useMutation as useConvexMutation, useQuery } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { claimSource, type Action } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { settingsRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import { claimSummary } from '../lib/claims';

const postable = new Set(['slack', 'github', 'linear']);

export function useClaims(item: Action, workspaceId?: Id<'workspaces'>) {
  const { snapshot, toast } = useWorkspace();
  const claims = useQuery(api.claims.forAction, item.claimCount ? { workspaceId, actionId: item.id } : 'skip');
  const post = useAction(api.claims.postCorrection);
  const recheck = useConvexMutation(api.claims.recheck);
  const checking = item.claimNote === 'Checking claims…';
  const [copied, setCopied] = useState<string>();
  const posting = useMutation({ mutationFn: (id: string) => post({ workspaceId, id }) });
  const connected = (provider: string) => snapshot.integrations.some((row) => row.provider === provider && row.connected);
  return {
    claims,
    loading: Boolean(item.claimCount) && claims === undefined,
    // Messages the agent sent can be checked (again) when claim checks are on.
    canCheck: Boolean(snapshot.settings.claimChecks && claimSource(item)) && !checking,
    checking,
    checked: Boolean(item.claimCount || item.claimNote),
    check: () => void recheck({ workspaceId, actionId: item.id }).catch((error) => toast(readableError(error, 'Reno couldn’t start the check.'))),
    summary: claims && claimSummary(claims.map(({ state }) => state)),
    note: item.claimNote,
    connectHref: workspaceHref(settingsRoutes.integrations, workspaceId),
    canPost: postable.has(item.app) && connected(item.app),
    postTarget: item.app === 'slack' ? 'Reply in the Slack thread' : item.app === 'github' ? 'Comment on GitHub' : 'Comment on Linear',
    posting: posting.isPending ? posting.variables : undefined,
    failedFor: posting.isError ? posting.variables : undefined,
    postError: posting.error && readableError(posting.error, 'Reno couldn’t post the correction.'),
    postCorrection: (id: string) => posting.mutate(id),
    copied,
    copy: (id: string, text: string) => void navigator.clipboard?.writeText(text).then(() => setCopied(id), () => setCopied(undefined)),
  };
}
