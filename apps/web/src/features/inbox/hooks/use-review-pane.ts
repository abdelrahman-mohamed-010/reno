import {
  agentName, databaseLabel, displayTitle, glyph, operationLabel, serviceOf, sessionLabel, commentLocation, commentOperation, linearReviewComment, providerNames, sentryIssueLocation, slackLocalTimes, slackToMarkdown,
  type Action, type Session,
} from '@reno/core';
import { activityTime, agoOf, dateOf } from '@/lib/format';
import { useWorkspace } from '@/lib/workspace';
import { historyOf, needsYou, placeName, rawDestination, resolvedLine, statusLine, toolLabel } from '../lib/detail';
import { useActionClaims, useEarlierClaims } from './use-claims';
import { useLiveLook } from './use-live';
import { useLoadedComment, useSlackNames, type CommentSource } from './use-source-checks';

function sourceLink(value?: string) {
  try {
    const url = new URL(value ?? '');
    return url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Where the action happened, for the top bar's arrow and the O key. A comment uses the same link as its card: the
 * captured one, the one Reno loaded from GitHub or Linear (often the only one for Linear), or a Linear review's.
 */
function actionSource(item: Action, app: string, isComment: boolean, loaded?: CommentSource) {
  const location = isComment ? commentLocation(item) : undefined;
  if (isComment && linearReviewComment(item)) {
    const review = sourceLink(item.refs.review);
    return review ? { href: review, label: 'Open review in Linear' } : undefined;
  }
  if (isComment && !location?.url && sourceLink(loaded?.url)) return { href: sourceLink(loaded?.url)!, label: `Open comment in ${app}` };
  const href = item.app === 'sentry' ? sentryIssueLocation(item.sentryOutcome?.url ?? item.refs.url)?.url
    : location ? location.url : sourceLink(item.refs.url);
  if (!href) return undefined;
  if (location?.direct) return { href, label: `Open comment in ${app}` };
  if (location?.parentUrl || item.app === 'sentry') return { href, label: `Open ${item.refs.pr ? 'PR' : 'issue'} in ${app}` };
  return { href, label: `Open in ${app}` };
}

const shellTools = /^(?:bash|powershell)$/i;

export function useReviewPane(item?: Action, session?: Session) {
  const { snapshot, workspaceId } = useWorkspace();
  const claims = useActionClaims(item, workspaceId);
  const earlier = useEarlierClaims(item, workspaceId);
  const connection = snapshot.integrations.find(({ provider }) => provider === item?.app);
  const slackNames = useSlackNames(item, connection, workspaceId);
  const loaded = useLoadedComment(item, workspaceId);
  const looking = useLiveLook(item, workspaceId);
  if (!item) return undefined;

  const app = item.app === 'other' ? agentName(item) : item.app === 'database' ? databaseLabel(item.refs)
    : item.app === 'operations' ? operationLabel(item.refs) : providerNames[item.app];
  const failed = item.result === 'error';
  const isComment = Boolean(commentOperation(item));
  const slackMessage = item.type === 'message' && item.app === 'slack';
  const slackEdit = item.type === 'message_edit' && item.app === 'slack';
  const place = placeName(item, slackNames.channel);
  const needs = needsYou(item, claims);
  const raw = rawDestination(item);
  // From the shell, the text kept is the command, except for a pull request opened or edited with `gh pr`: then it's the
  // pull request's title and body, which people read as Markdown, like a comment.
  const pullRequestText = item.app === 'github' && /^(?:pr_open|pr_edit|create_pull_request|update_pull_request)$/.test(item.type);
  const command = shellTools.test(item.tool) && item.app !== 'database' && !pullRequestText ? item.content : undefined;
  // The same title as the item's row in the list, so the two always read alike.
  const title = displayTitle(item);
  // The repository under the title, unless the title or the place already says it. A Slack message isn't about one.
  const repo = !slackMessage && item.refs.repo && !place.includes(item.refs.repo) && !title.includes(item.refs.repo) ? item.refs.repo : undefined;
  return {
    app, claims, failed, isComment, workspaceId, needs,
    service: serviceOf(item),
    source: actionSource(item, app, isComment, loaded),
    /** Why the toolbar's Open is off when there's no link, so the button stays in its place and says why. */
    noSource: item.app === 'database' ? 'Database changes have no page to open' : item.app === 'operations' ? 'Nothing to open: Reno only saw the command'
      : item.app === 'other' ? 'Nothing to open for this action'
      : `Nothing to open: Reno didn’t capture where this is in ${app}`,
    sourceConnected: Boolean(connection?.connected),
    title,
    destination: place && !title.includes(place) ? place : undefined,
    facts: repo ? [{ icon: 'branch' as const, label: repo }] : [],
    place: place || app,
    author: item.refs.author ?? 'You',
    agent: { name: agentName(item), service: item.agent ?? 'claude' },
    status: statusLine({ ...item, title }, { looking }),
    resolved: resolvedLine(item, claims),
    history: historyOf(item, earlier),
    content: item.app === 'slack' && item.content ? slackToMarkdown(item.content, item.slackNames?.people) : item.content,
    /** A shell command the agent ran (a push, a deploy), shown as the command rather than a message. */
    command,
    contentTitle: slackEdit || (slackMessage && item.agentEdit) ? (failed ? 'Attempted edit' : 'Edited message')
      // One label for what the agent sent, whatever it was; only an attempt or an edit says so.
      : slackMessage && failed ? 'Attempted message' : 'As sent',
    contentBadge: item.agentEdit ? 'Edited by agent' : undefined,
    // The tool's error, in the record when "What needs you" doesn't already show it.
    error: failed && item.error && !needs?.lines.some(({ key }) => key === 'failed') ? item.error : undefined,
    showSentryCheck: item.app === 'sentry' && item.type === 'issue_resolve' && !failed,
    session: { label: sessionLabel(session), initial: glyph(session) },
    date: dateOf(item.at),
    time: activityTime(item.at),
    details: {
      tool: toolLabel(item.tool, item.content),
      rawTool: item.tool,
      conversation: raw,
      // The header shows the repository under the title; a Slack message's session repository is only context.
      repo: slackMessage ? item.refs.repo : undefined,
      environment: item.refs.environment === 'production' ? 'Production' : item.refs.environment === 'staging' ? 'Staging' : undefined,
      // Whether the message is still there: when Reno last saw it, or why it can't tell (with how to fix it).
      live: item.live?.state === 'present' ? `Yes, checked ${agoOf(item.live.checkedAt ?? item.live.at)}`
        : item.live?.state === 'unknown' ? item.live.note : undefined,
      slackLookup: raw && connection?.connected ? slackNames : undefined,
      // The local time it reached each person it was for, when Slack shared their time zone: "3:12 AM for Sam (night)".
      theirTime: item.app === 'slack' ? slackLocalTimes(item).map(({ name, time, night }) => `${time} for ${name}${night ? ' (night)' : ''}`).join(', ') || undefined : undefined,
    },
  };
}
