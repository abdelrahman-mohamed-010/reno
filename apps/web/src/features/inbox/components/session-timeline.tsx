import type { MouseEvent } from 'react';
import { Link } from 'react-router';
import { ActivitySection, Button, Icon, SessionTimeline } from '@reno/ui';
import { displayTitle, serviceOf, type Action, type Session } from '@reno/core';
import type { Id } from '@/lib/convex';
import { activityTime } from '@/lib/format';
import { useSessionTimeline } from '../hooks/use-session-timeline';
import { previewOf } from '../lib/row-status';
import { ActionStatus } from './feed-row';

/** Where another item of the session opens: its address, and the click that opens it without reloading the app. */
export type OpenItem = (id: string) => { href: string; onOpen: (event: MouseEvent<HTMLAnchorElement>) => void };

/** "In this session": what the same agent run did before and after this item, without leaving it. */
export function SessionTimelineSection({ item, session, workspaceId, openItem, sessionHref }: {
  item: Action; session?: Session; workspaceId?: Id<'workspaces'>; openItem: OpenItem; sessionHref?: string;
}) {
  const timeline = useSessionTimeline(item, session, workspaceId);
  if (timeline.loading || timeline.alone) return null;

  const detail = [session?.branch, `${timeline.count}${timeline.partial ? '+' : ''} actions`].filter(Boolean).join(' · ');
  return <ActivitySection title="In this session" detail={detail} actions={
    <Button size="sm" variant="ghost" onClick={() => void timeline.copySummary()}>
      <Icon name={timeline.copied ? 'check' : 'copy'} size={13}/>{timeline.copied ? 'Copied' : 'Copy summary'}
    </Button>
  }>
    <SessionTimeline earlier={timeline.earlier} later={timeline.later} onEarlier={timeline.showEarlier} onLater={timeline.showLater}
      entries={timeline.visible.map(({ action, current, related, gap }) => ({
        id: action.id, time: activityTime(action.at), service: serviceOf(action), title: displayTitle(action),
        status: <ActionStatus item={action} limit={1}/>, current, related, gap,
        ...current ? {} : { ...openItem(action.id), preview: previewOf(action) },
      }))}/>
    {timeline.beyond && sessionHref && <Link className="textLink timelineWhole" to={sessionHref}>See every action in this session</Link>}
  </ActivitySection>;
}
