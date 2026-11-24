import { useAction, useMutation as useConvexMutation, useQuery } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { checkable, claimCheckOffer, claimNotes, claimSource, type Action } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { whenOf } from '@/lib/format';
import { settingsRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import { claimSummary, type ActionClaims } from '../lib/claims';

const postable = new Set(['slack', 'github', 'linear']);

export function useActionClaims(item?: Action, workspaceId?: Id<'workspaces'>) {
  return useQuery(api.claims.review.forAction, item?.claimCount ? { workspaceId, actionId: item.id } : 'skip');
}

export function useClaims(item: Action, claims: ActionClaims | undefined, workspaceId?: Id<'workspaces'>) {
  const { snapshot, toast } = useWorkspace();
  const post = useAction(api.claims.review.postCorrection);
  const recheck = useConvexMutation(api.claims.review.recheck);
  const [copied, setCopied] = useState<string>();
  const posting = useMutation({ mutationFn: (id: string) => post({ workspaceId, id }) });
  const connected = (provider: string) => snapshot.integrations.some((row) => row.provider === provider && row.connected);
  const slackAccount = snapshot.integrations.find((row) => row.provider === 'slack')?.slackAccount;
  const slackCorrectionsAsYou = Boolean(slackAccount && !slackAccount.error && slackAccount.correctionsAsYou);
  const eligible = Boolean(snapshot.settings.claimChecks && claimSource(item));
  // While results load, offer nothing rather than a button that might disappear.
  const offer = eligible && !(item.claimCount && claims === undefined)
    ? claimCheckOffer(item, claims?.flatMap(({ checks }) => checks)) : undefined;
  // Statements Reno has no way to check aren't results: they're listed apart, and only beside ones it checked.
  const shown = claims?.filter(checkable);
  const unchecked = claims?.filter((claim) => !checkable(claim)) ?? [];
  const status = item.claimNote === claimNotes.checking ? 'checking' as const
    : !item.claimCount && item.claimNote === claimNotes.none || shown?.length === 0 ? 'none' as const
      : !item.claimCount && item.claimNote ? 'failed' as const
        : item.claimCount ? 'checked' as const : 'unchecked' as const;
  return {
    claims: shown, unchecked: shown?.length ? unchecked : [],
    loading: Boolean(item.claimCount) && claims === undefined,
    status,
    visible: status !== 'unchecked' || eligible,
    offer,
    check: () => void recheck({ workspaceId, actionId: item.id }).catch((error) => toast(readableError(error, 'Reno couldn’t start the check.'))),
    summary: shown && claimSummary(shown.map(({ state }) => state), unchecked.length),
    note: status === 'failed' ? item.claimNote : undefined,
    // Waiting on a busy or unreachable AI: why, and when Reno tries again.
    retry: status === 'checking' && item.claimRetry ? `${item.claimRetry.reason}. Reno will try again at ${whenOf(item.claimRetry.at)}.` : undefined,
    connectHref: workspaceHref(settingsRoutes.integrations, workspaceId),
    canPost: postable.has(item.app) && connected(item.app),
    postTarget: item.app === 'slack' ? slackCorrectionsAsYou ? 'Reply as you in the Slack thread' : 'Reply in the Slack thread'
      : item.app === 'github' ? 'Comment on GitHub' : 'Comment on Linear',
    posting: posting.isPending ? posting.variables : undefined,
    failedFor: posting.isError ? posting.variables : undefined,
    postError: posting.error && readableError(posting.error, 'Reno couldn’t post the correction.'),
    postCorrection: (id: string) => posting.mutate(id),
    copied,
    copy: (id: string, text: string) => void navigator.clipboard?.writeText(text).then(() => setCopied(id), () => setCopied(undefined)),
  };
}
