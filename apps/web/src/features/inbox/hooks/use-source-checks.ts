import { useAction } from 'convex/react';
import { skipToken, useMutation, useQuery } from '@tanstack/react-query';
import { commentLocation, commentOperation, linearReviewComment, sentryIssueId, sentryIssueLocation, slackId, type Action, type Integration } from '@reno/core';
import type { FunctionReturnType } from 'convex/server';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { activityTime, dateOf, timeOf } from '@/lib/format';
import { settingsRoutes, workspaceHref } from '@/lib/routing';

export function useSlackNames(item: Action | undefined, connection: Integration | undefined, workspaceId?: Id<'workspaces'>) {
  const load = useAction(api.integrations.slackDirectory.loadNames);
  const id = item?.app === 'slack' && !item.slackNames?.channel && slackId.test(item.destination) && connection?.connected ? item.id : undefined;
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['slack-names', workspaceId, id, connection?.lastSyncAt],
    queryFn: id ? () => load({ actionId: id, workspaceId }) : skipToken,
    staleTime: Infinity,
    retry: false,
  });
  const failure = data?.error ?? (error ? readableError(error, 'Reno couldn’t look up this conversation in Slack.') : undefined);
  // Trying again helps only when the request failed or Slack didn't answer; not when the app can't see the
  // conversation (a direct message it isn't in) or lacks a scope, which only a change in Slack fixes.
  const retryable = Boolean(error) || /Try the lookup again|couldn’t look up this conversation/.test(data?.error ?? '');
  return {
    channel: data?.channel,
    message: isFetching ? 'Looking up the Slack conversation…' : failure,
    retry: id && failure && retryable && !isFetching ? () => void refetch() : undefined,
  };
}

export const commentSourceKey = (workspaceId: Id<'workspaces'> | undefined, id: string | undefined) => ['comment-source', workspaceId, id] as const;
export type CommentSource = FunctionReturnType<typeof api.inbox.comments.load>;

/** The comment the card loaded from GitHub or Linear, read from the card's own request: this never loads anything itself. */
export function useLoadedComment(item: Action | undefined, workspaceId?: Id<'workspaces'>) {
  return useQuery<CommentSource>({ queryKey: commentSourceKey(workspaceId, item?.id), queryFn: skipToken }).data;
}

export function useCommentSource(item: Action, connected: boolean, workspaceId?: Id<'workspaces'>) {
  const load = useAction(api.inbox.comments.load);
  const app = item.app === 'linear' ? 'Linear' : 'GitHub';
  const operation = commentOperation(item);
  const location = commentLocation(item);
  const captured = item.agentEdit ? item.content : item.content || undefined;
  // Without a captured link, Reno can still find a GitHub comment by author, time and pull request.
  const findable = item.app === 'github' && item.result === 'ok' && operation === 'post' && !location.id && Boolean(item.refs.repo)
    && Boolean(item.refs.pr ?? /^#\d+$/.test(item.refs.issue ?? ''));
  // Linear's API can't read review comments, so those are never loaded; the captured text is what was posted.
  const review = linearReviewComment(item);
  const canLoad = !review && item.result === 'ok' && (operation === 'post' || operation === 'edit')
    && (Boolean(location.id) || findable) && (!captured || !location.direct);
  const { data: source, isFetching: loading, error, refetch } = useQuery({
    queryKey: commentSourceKey(workspaceId, item.id),
    queryFn: () => load({ id: item.id, workspaceId }),
    enabled: connected && canLoad,
    staleTime: Infinity,
    retryOnMount: false,
  });
  const body = captured ?? source?.body;
  const heading = item.result === 'error' ? 'Attempted comment'
    : operation === 'draft' ? 'Draft comment'
    : !captured && source ? `Current comment on ${app}` : 'As sent';
  // Sent as the account the agent used. When that wasn't captured, it was the connected person: "You".
  const author = item.refs.author ?? source?.author ?? 'You';
  const placeholder = operation === 'delete' && item.result === 'ok'
    ? 'The tool reported a comment deletion.' : 'Comment text was unavailable in the captured output.';
  return {
    app, author, loading, heading, body, placeholder, canLoad,
    retry: () => { void refetch(); },
    // With the text already captured, loading only looks for its link. A failure there changes nothing on screen.
    error: error && !captured ? readableError(error, `Reno couldn’t load this comment from ${app}.`) : undefined,
    sourceUrl: review ? item.refs.review : source?.url ?? location.url,
    sourceLabel: review ? 'Open review in Linear' : `Open comment in ${app}`,
    time: captured !== undefined ? activityTime(item.at) : undefined,
    connectHref: workspaceHref(settingsRoutes.integrations, workspaceId),
  };
}

const sentryStatuses = { resolved: 'Resolved', unresolved: 'Unresolved', ignored: 'Archived', other: 'Unknown' };
const dateAndTime = (value: number) => `${dateOf(value)}, ${timeOf(value)}`;

export function useSentryCheck(item: Action, workspaceId?: Id<'workspaces'>) {
  const check = useAction(api.integrations.sentry.check);
  const { mutate, isPending, error } = useMutation({ mutationFn: () => check({ id: item.id, workspaceId }) });
  const outcome = item.sentryOutcome;
  const findings = outcome && [
    { label: 'Issue status', value: sentryStatuses[outcome.issueStatus] },
    { label: 'Events after resolve', value: `${outcome.capped ? 'At least ' : ''}${outcome.events.toLocaleString()}` },
    ...(outcome.latestAt === undefined ? [] : [{ label: 'Latest event', value: dateAndTime(outcome.latestAt) }]),
    { label: 'Checked', value: dateAndTime(outcome.checkedAt) },
  ];
  return {
    findings, isPending, runCheck: () => mutate(),
    hasIssue: Boolean(sentryIssueId(item.refs.issue) ?? sentryIssueLocation(item.refs.url)),
    label: isPending ? 'Checking…' : outcome ? 'Check again' : 'Check Sentry',
    error: error && readableError(error, 'Reno couldn’t check this issue in Sentry.'),
    connectHref: workspaceHref(settingsRoutes.integrations, workspaceId),
  };
}
