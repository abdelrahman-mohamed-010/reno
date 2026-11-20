import { agentName, databaseLabel, serviceOf, commentLocation, commentOperation, providerNames, sentryIssueLocation, slackId, slackToMarkdown, type Action, type Session } from '@reno/core';
import { activityTime, dateOf } from '@/lib/format';
import { useWorkspace } from '@/lib/workspace';
import { glyph, sessionLabel } from '../lib/session';
import { useActionClaims } from './use-claims';
import { useSlackNames } from './use-source-checks';

function sourceLink(value?: string) {
  try {
    const url = new URL(value ?? '');
    return url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function actionSource(item: Action, app: string, isComment: boolean) {
  const location = isComment ? commentLocation(item) : undefined;
  const href = item.app === 'sentry' ? sentryIssueLocation(item.sentryOutcome?.url ?? item.refs.url)?.url
    : location ? location.url : sourceLink(item.refs.url);
  if (!href) return undefined;
  if (location?.direct) return { href, label: `Open comment in ${app}` };
  if (location?.parentUrl || item.app === 'sentry') return { href, label: `Open ${item.refs.pr ? 'PR' : 'issue'} in ${app}` };
  return { href, label: `Open in ${app}` };
}

export function useReviewPane(item?: Action, session?: Session) {
  const { snapshot, workspaceId } = useWorkspace();
  const claims = useActionClaims(item, workspaceId);
  const connection = snapshot.integrations.find(({ provider }) => provider === item?.app);
  const slackNames = useSlackNames(item, connection, workspaceId);
  if (!item) return undefined;

  const app = item.app === 'other' ? agentName(item) : item.app === 'database' ? databaseLabel(item.refs) : providerNames[item.app];
  const failed = item.result === 'error';
  const isComment = Boolean(commentOperation(item));
  const slackMessage = item.type === 'message' && item.app === 'slack';
  const slackEdit = item.type === 'message_edit' && item.app === 'slack';
  // An unresolved Slack ID says what it is instead of standing alone.
  const destination = item.slackNames?.channel ?? slackNames.channel ?? item.destination;
  const unresolved = item.app === 'slack' && slackId.test(destination);
  const place = unresolved ? `${/^[DUW]/.test(destination) ? 'Slack DM' : 'Slack channel'} ${destination}` : destination;
  const facts = [
    ...(item.refs.repo ? [{ icon: 'branch', label: item.refs.repo } as const] : []),
    ...(item.reviewRequested ? [{ icon: 'attention', label: 'Review requested by a capture rule' } as const] : []),
  ];
  return {
    app, claims, facts, failed, isComment, workspaceId,
    service: serviceOf(item),
    source: actionSource(item, app, isComment),
    sourceConnected: Boolean(connection?.connected),
    title: slackMessage ? (failed ? 'Attempted Slack post' : 'Post to Slack') : item.title,
    destination: place && (slackMessage || !item.title.includes(place)) ? place : undefined,
    place: place || app,
    slackLookup: unresolved && connection?.connected ? slackNames : undefined,
    content: item.app === 'slack' && item.content ? slackToMarkdown(item.content, item.slackNames?.people) : item.content,
    contentTitle: slackEdit || (slackMessage && item.agentEdit) ? (failed ? 'Attempted edit' : 'Edited message')
      : slackMessage ? (failed ? 'Attempted message' : 'Message as sent') : 'Captured content',
    contentBadge: item.agentEdit ? 'Edited by agent' : item.refs.messageId ? 'Message captured' : undefined,
    showSentryCheck: item.app === 'sentry' && item.type === 'issue_resolve' && !failed,
    session: { label: sessionLabel(session), initial: glyph(session) },
    date: dateOf(item.at),
    time: activityTime(item.at),
  };
}
