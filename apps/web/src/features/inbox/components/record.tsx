import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { ActivitySection, Icon, MessageBody, MessageSurface } from '@reno/ui';
import type { Action } from '@reno/core';
import type { useMessage } from '../hooks/use-message';
import type { useReviewPane } from '../hooks/use-review-pane';
import type { HistoryEntry } from '../lib/detail';
import { CommentCard } from './comment-card';
import type { OpenItem } from './session-timeline';
import { SlackMessage } from './slack-message';

type Review = NonNullable<ReturnType<typeof useReviewPane>>;

/** What happened to the record since it was captured: the agent's edits, earlier versions, your edits, what it deleted. */
function History({ entries, openItem }: { entries: HistoryEntry[]; openItem: OpenItem }) {
  if (!entries.length) return null;
  return <ul className="recordHistory" aria-label="History">
    {entries.map(({ key, icon, text, link }) => <li key={key}>
      <Icon name={icon} size={13}/>
      <span>{text}{link && <> <Link className="inlineLink" to={openItem(link.actionId).href} onClick={openItem(link.actionId).onOpen}>{link.label}</Link></>}</span>
    </li>)}
  </ul>;
}

/**
 * The record: what the agent did and said, as it was sent, never rewritten. A comment or Slack message as posted, a
 * database statement, a shell command, or the captured text, led by what it is now when Reno can read it (a Linear
 * issue's status, assignee and labels); then the tool's error, and what happened to it since.
 */
export function Record({ item, review, message, openItem, properties }: {
  item: Action; review: Review; message: ReturnType<typeof useMessage>; openItem: OpenItem;
  /** What the record is now, just above it, such as a Linear issue’s status and assignee in Linear. */
  properties?: ReactNode;
}) {
  const body = item.app === 'database' && item.content ? <ActivitySection title="Statement"><pre className="command">{item.content}</pre></ActivitySection>
    : review.isComment ? <CommentCard item={item} message={message}/>
      : item.app === 'slack' && item.type === 'message' && (item.content || item.agentEdit || item.commentEdit)
        ? <SlackMessage message={message} title={review.contentTitle} badge={review.contentBadge}
          author={review.author} via={review.agent.name} service={review.agent.service} time={review.time} href={review.source?.href}/>
        : review.command ? <ActivitySection title={review.failed ? 'Command it tried' : 'Command'}><pre className="command">{review.command}</pre></ActivitySection>
          : (item.content || item.agentEdit) && <ActivitySection title={review.contentTitle}>
            <MessageSurface badge={review.contentBadge}>
              <MessageBody service={review.agent.service} author={review.author} via={review.agent.name} time={review.time}>
                {review.content === undefined ? 'Edited message text was unavailable.' : review.content || 'Empty message body'}
              </MessageBody>
            </MessageSurface>
          </ActivitySection>;
  return <div id="item-record">
    {properties}
    {body}
    {review.error && <ActivitySection title="Error"><pre className="command whitespace-pre-wrap">{review.error}</pre></ActivitySection>}
    <History entries={review.history} openItem={openItem}/>
  </div>;
}
