import { ActivityRow, Chip } from '@reno/ui';
import { needsAttention, type Action, type Session } from '@reno/core';
import { activityTime } from '@/lib/format';
import { glyph } from '../lib/session';

export function FeedRow({ item, session, active, onClick }: { item: Action; session?: Session; active: boolean; onClick: () => void }) {
  const status = item.result === 'error' ? <Chip tone="bad" icon="bad">Failed</Chip>
    : item.sentryOutcome && item.sentryOutcome.events > 0 ? <Chip tone="warn" icon="attention">New events</Chip>
      : <Chip>Captured</Chip>;
  return <ActivityRow id={`feed-${item.id}`} active={active} onClick={onClick} service={item.app} title={item.title}
    unread={needsAttention(item)} time={activityTime(item.at)} initial={glyph(session)}
    preview={item.content ?? item.error ?? item.destination} status={status}/>;
}
