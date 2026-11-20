import { ActivityRow, Chip } from '@reno/ui';
import { claimAlarm, claimNotes, displayTitle, plainPreview, serviceOf, slackToMarkdown, type Action, type Session } from '@reno/core';
import { activityTime } from '@/lib/format';
import { glyph } from '../lib/session';
import { claimLabel, claimTone } from '../lib/claims';

export function FeedRow({ item, session, active, onClick }: { item: Action; session?: Session; active: boolean; onClick: () => void }) {
  const claim = item.claimState && <Chip tone={claimTone[item.claimState]}>{claimLabel(item.claimState)}</Chip>;
  const status = item.result === 'error' ? <Chip tone="bad">Failed</Chip>
    : item.undone ? <Chip tone="mute">Undone</Chip>
    : claimAlarm(item.claimState) ? claim
      : item.sentryOutcome && item.sentryOutcome.events > 0 ? <Chip tone="warn">New events</Chip>
      : item.workflowFlag && !item.reviewed ? <Chip tone="warn">Flagged</Chip>
        : item.app === 'database' && item.refs.destructive ? <Chip tone="bad">Destructive</Chip>
          : item.app === 'database' && item.refs.environment === 'production' ? <Chip tone="warn">Production</Chip>
            : claim || (item.claimNote === claimNotes.checking ? <Chip tone="info">{claimLabel('checking')}</Chip>
              : <Chip tone="mute">{item.claimNote === claimNotes.none ? 'No claims' : 'Captured'}</Chip>);
  return <ActivityRow id={`feed-${item.id}`} active={active} onClick={onClick} service={serviceOf(item)} title={displayTitle(item)}
    unread={!item.reviewed} time={activityTime(item.at)} initial={glyph(session)}
    preview={(item.content ? plainPreview(item.app === 'slack' ? slackToMarkdown(item.content, item.slackNames?.people) : item.content) : undefined) ?? item.error ?? item.destination} status={status}/>;
}
