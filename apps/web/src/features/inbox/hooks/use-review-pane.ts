import { agentName, commentLocation, commentOperation, providerNames, sentryIssueLocation, slackId, slackToMarkdown, type Action, type Session } from '@reno/core';
import { activityTime, dateOf } from '@/lib/format';
import { useWorkspace } from '@/lib/workspace';
import { glyph, sessionLabel } from '../lib/session';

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
  if (!item) return undefined;

  const app = item.app === 'other' ? agentName(item) : providerNames[item.app];
  const failed = item.result === 'error';
  const isComment = Boolean(commentOperation(item));
  const slackMessage = item.type === 'message' && item.app === 'slack';
  // An unresolved Slack ID says what it is instead of standing alone.
  const unresolved = item.app === 'slack' && item.destination && slackId.test(item.destination);
  const place = unresolved ? `Slack channel ${item.destination}` : item.destination;
  const facts = [
    failed ? { icon: 'bad', label: 'Tool call returned an error' } as const
      : { icon: 'check', label: 'Tool call succeeded' } as const,
    ...(item.refs.repo ? [{ icon: 'branch', label: item.refs.repo } as const] : []),
    ...(item.reviewRequested ? [{ icon: 'attention', label: 'Review requested by a capture rule' } as const] : []),
  ];
  return {
    app, facts, failed, isComment, workspaceId,
    service: item.app,
    source: actionSource(item, app, isComment),
    sourceConnected: snapshot.integrations.some(({ provider, connected }) => provider === item.app && connected),
    title: slackMessage ? (failed ? 'Attempted Slack post' : 'Post to Slack') : item.title,
    destination: place && (slackMessage || !item.title.includes(place)) ? place : undefined,
    place: place || app,
    placeDetail: unresolved ? `${place} (connect Slack to show its name)` : place || app,
    content: item.app === 'slack' && item.content ? slackToMarkdown(item.content, item.slackNames?.people) : item.content,
    contentTitle: slackMessage ? (failed ? 'Attempted message' : 'Message as sent') : 'Captured content',
    showSentryCheck: item.app === 'sentry' && item.type === 'issue_resolve' && !failed,
    session: { label: sessionLabel(session), initial: glyph(session) },
    date: dateOf(item.at),
    time: activityTime(item.at),
  };
}
