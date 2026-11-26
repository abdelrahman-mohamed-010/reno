import { useAction, useMutation as useConvexMutation, useQuery } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { checkable, claimCheckOffer, claimNotes, claimSource, type Action, type Capability } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { browserTimeZone, whenOf } from '@/lib/format';
import { settingsRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import { claimSummary, feedbackLabel, type ActionClaims, type FeedbackReason } from '../lib/claims';
import { placeName } from '../lib/detail';
import { canRun, useCapabilities } from './use-capabilities';

type Claim = ActionClaims[number];

export function useActionClaims(item?: Action, workspaceId?: Id<'workspaces'>) {
  // The browser's time zone, so the correction names when the message was posted the way you read times.
  return useQuery(api.claims.review.forAction, item?.claimCount ? { workspaceId, actionId: item.id, timeZone: browserTimeZone() } : 'skip');
}

/** Claims from earlier versions of a message the agent edited, that didn't match and were edited out. */
export function useEarlierClaims(item?: Action, workspaceId?: Id<'workspaces'>) {
  return useQuery(api.claims.review.earlier, item?.agentEdit ? { workspaceId, actionId: item.id } : 'skip');
}

/** Where a correction goes and as whom, for its confirm: "Reno comments on #24 in acme/web as you." */
function correctionTarget(item: Action, postAs?: Claim['postAs']) {
  const as = postAs === 'app' ? 'as Reno’s app' : 'as you';
  const place = placeName(item);
  const where = item.app === 'slack' ? `Reno replies in the message’s thread in ${place === 'Direct message' ? 'the direct message' : place}`
    : item.app === 'github' ? `Reno comments on ${place}` : `Reno comments on ${place} in Linear`;
  return { description: `${where} ${as}.`, confirm: postAs === 'app' ? 'Post as Reno’s app' : 'Post as you' };
}

// A refusal the server explains (it's true now, the message is gone): news, not a failure.
const nothingToDo = /Nothing to correct\.$|already posted\.$/;

export function useClaims(item: Action | undefined, claims: ActionClaims | undefined, workspaceId?: Id<'workspaces'>) {
  const { snapshot, toast } = useWorkspace();
  const capabilities = useCapabilities();
  const post = useAction(api.claims.review.postCorrection);
  const recheck = useConvexMutation(api.claims.review.recheck);
  const rateClaim = useConvexMutation(api.claims.feedback.rate);
  const answers = useQuery(api.claims.feedback.forAction, item?.claimCount ? { workspaceId, actionId: item.id } : 'skip');
  const [copied, setCopied] = useState<string>();
  // The statement whose correction is being confirmed, and what each "wrong" answer canceled.
  const [confirming, setConfirming] = useState<string>();
  const [canceled, setCanceled] = useState<Record<string, string[]>>({});
  const posting = useMutation({
    mutationFn: (id: string) => post({ workspaceId, id, timeZone: browserTimeZone() }),
    onSuccess: () => { setConfirming(undefined); toast('Correction posted'); },
  });
  const rating = useMutation({
    mutationFn: ({ id, right, reason }: { id: string; right: boolean; reason?: FeedbackReason }) => rateClaim({ workspaceId, id, right, reason }),
    onSuccess: ({ canceled: stopped }, { id, right }) => {
      setCanceled((current) => ({ ...current, [id]: stopped }));
      toast(right ? 'Thanks. Reno keeps this result.' : stopped.length ? `Marked wrong. Canceled: ${stopped.join(', ')}` : 'Marked wrong. It no longer needs attention.');
    },
    onError: (error) => toast(readableError(error, 'Reno couldn’t save your answer. Try again.')),
  });
  const eligible = Boolean(item && snapshot.settings.claimChecks && claimSource(item));
  // While results load, offer nothing rather than a button that might disappear.
  const offer = item && eligible && !(item.claimCount && claims === undefined)
    ? claimCheckOffer(item, claims?.flatMap(({ checks }) => checks)) : undefined;
  // Statements Reno has no way to check aren't results: they're listed apart, and only beside ones it checked.
  const shown = claims?.filter(checkable);
  const unchecked = claims?.filter((claim) => !checkable(claim)) ?? [];
  const status = item?.claimNote === claimNotes.checking ? 'checking' as const
    : !item?.claimCount && item?.claimNote === claimNotes.none || shown?.length === 0 ? 'none' as const
      : !item?.claimCount && item?.claimNote ? 'failed' as const
        : item?.claimCount ? 'checked' as const : 'unchecked' as const;
  const confirmClaim = item && claims?.find(({ id }) => id === confirming);
  const postFailure = posting.error ? readableError(posting.error, 'Reno couldn’t post the correction. Nothing was posted.') : undefined;
  return {
    claims: shown, unchecked: shown?.length ? unchecked : [],
    loading: Boolean(item?.claimCount) && claims === undefined,
    status,
    visible: status !== 'unchecked' || eligible,
    offer,
    check: () => item && void recheck({ workspaceId, actionId: item.id }).catch((error) => toast(readableError(error, 'Reno couldn’t start the check.'))),
    summary: shown && claimSummary(shown, unchecked.length),
    note: status === 'failed' ? item?.claimNote : undefined,
    // Waiting on a busy or unreachable AI: why, and when Reno tries again.
    retry: status === 'checking' && item?.claimRetry ? `${item.claimRetry.reason}. Reno will try again at ${whenOf(item.claimRetry.at)}.` : undefined,
    connectHref: workspaceHref(settingsRoutes.integrations, workspaceId),
    /** Whether the statement's correction can be posted now and, when not, why and the fix. */
    correction(claim: Claim) {
      const can: Capability = item ? capabilities.of(item, 'correct', claim) : { status: 'none' };
      return { can, ready: canRun(can) && claim.offered, fixHref: can.fix && capabilities.fixHref(can.fix) };
    },
    /** The correction being confirmed: where it goes, as whom, and what the server answered. */
    confirm: confirmClaim && {
      claim: confirmClaim, ...correctionTarget(item!, confirmClaim.postAs),
      posting: posting.isPending,
      refused: postFailure && nothingToDo.test(postFailure) ? postFailure : undefined,
      error: postFailure && !nothingToDo.test(postFailure) ? postFailure : undefined,
    },
    askToPost: (id: string) => { posting.reset(); setConfirming(id); },
    closeConfirm: () => { setConfirming(undefined); posting.reset(); },
    postCorrection: () => { if (confirming && !posting.isPending) posting.mutate(confirming); },
    /** Your answer on a statement that didn't match: right, or wrong and why. */
    answer: (id: string) => {
      const row = answers?.find(({ statementId }) => statementId === id);
      return row && { right: row.right, reason: feedbackLabel(row.reason) };
    },
    /** What a "wrong" answer canceled: workflow corrections and Undos this claim started, still in their cancel window. */
    canceledFor: (id: string) => canceled[id] ?? [],
    rate: (id: string, right: boolean, reason?: FeedbackReason) => rating.mutate({ id, right, reason }),
    rating: rating.isPending ? rating.variables?.id : undefined,
    copied,
    copy: (id: string, text: string) => void navigator.clipboard?.writeText(text).then(() => setCopied(id), () => setCopied(undefined)),
  };
}
