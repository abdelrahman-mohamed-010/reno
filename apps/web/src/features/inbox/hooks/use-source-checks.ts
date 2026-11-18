import { useAction } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import { commentLocation, commentOperation, sentryIssueId, sentryIssueLocation, type Action } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { activityTime, dateOf, timeOf } from '@/lib/format';
import { settingsRoutes, workspaceHref } from '@/lib/routing';

export function useCommentSource(item: Action, workspaceId?: Id<'workspaces'>) {
  const load = useAction(api.sources.loadComment);
  const { data: source, isPending: loading, error, mutate: fetchComment } = useMutation({
    mutationFn: () => load({ id: item.id, workspaceId }),
  });
  const app = item.app === 'linear' ? 'Linear' : 'GitHub';
  const operation = commentOperation(item);
  const location = commentLocation(item);
  const captured = item.content || undefined;
  const body = captured ?? source?.body;
  // Without a captured link, Reno can still find a GitHub comment by author, time and pull request.
  const findable = item.app === 'github' && item.result === 'ok' && operation === 'post' && !location.id && Boolean(item.refs.repo)
    && Boolean(item.refs.pr ?? /^#d+$/.test(item.refs.issue ?? ''));
  const canLoad = item.result === 'ok' && (operation === 'post' || operation === 'edit')
    && (Boolean(location.id) || findable) && (!captured || !location.direct) && !source;
  const heading = item.result === 'error' ? 'Attempted comment'
    : operation === 'draft' ? 'Draft comment'
    : !captured && source ? `Current comment on ${app}` : 'Captured comment';
  // Sent as the account the agent used. When that wasn't captured, it was the connected person: "You".
  const author = item.refs.author ?? source?.author ?? 'You';
  const placeholder = operation === 'delete' && item.result === 'ok'
    ? 'The tool reported a comment deletion.' : 'Comment text was unavailable in the captured output.';
  return {
    app, author, loading, heading, body, placeholder, canLoad, loadLabel: findable ? `Find on ${app}` : `Load from ${app}`,
    fetchComment: () => fetchComment(),
    error: error && readableError(error, `Reno couldn’t load this comment from ${app}.`),
    sourceUrl: !location.direct ? source?.url : undefined,
    destination: source?.destination || item.destination || app,
    time: captured !== undefined ? activityTime(item.at) : undefined,
    connectHref: workspaceHref(settingsRoutes.integrations, workspaceId),
  };
}

const sentryStatuses = { resolved: 'Resolved', unresolved: 'Unresolved', ignored: 'Archived', other: 'Unknown' };
const dateAndTime = (value: number) => `${dateOf(value)}, ${timeOf(value)}`;

export function useSentryCheck(item: Action, workspaceId?: Id<'workspaces'>) {
  const check = useAction(api.sentry.check);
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
