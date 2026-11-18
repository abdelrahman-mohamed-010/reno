import { ActivityRow, Chip } from '@reno/ui';
import { claimAlarm, claimNotes, displayTitle, needsAttention, plainPreview, slackToMarkdown, type Action, type Session } from '@reno/core';
import { activityTime } from '@/lib/format';
import { glyph } from '../lib/session';
import { claimIcon, claimLabel, claimTone } from '../lib/claims';

export function FeedRow({ item, session, active, onClick }: { item: Action; session?: Session; active: boolean; onClick: () => void }) {
  const claim = item.claimState && <Chip tone={claimTone[item.claimState]} icon={claimIcon[item.claimState]}>{claimLabel(item.claimState)}</Chip>;
  const status = item.result === 'error' ? <Chip tone="bad" icon="bad">Failed</Chip>
    : item.undone ? <Chip tone="mute" icon="refresh">Undone</Chip>
    : claimAlarm(item.claimState) ? claim
      : item.sentryOutcome && item.sentryOutcome.events > 0 ? <Chip tone="warn" icon="attention">New events</Chip>
        : claim || (item.claimNote === claimNotes.none ? <Chip tone="mute">No claims</Chip> : <Chip>Captured</Chip>);
  return <ActivityRow id={`feed-${item.id}`} active={active} onClick={onClick} service={item.app} title={displayTitle(item)}
    unread={needsAttention(item)} time={activityTime(item.at)} initial={glyph(session)}
    preview={(item.content ? plainPreview(item.app === 'slack' ? slackToMarkdown(item.content, item.slackNames?.people) : item.content) : undefined) ?? item.error ?? item.destination} status={status}/>;
}
