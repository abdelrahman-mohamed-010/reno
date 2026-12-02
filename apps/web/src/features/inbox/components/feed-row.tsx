import { forwardRef, type ComponentPropsWithoutRef, type ReactElement } from 'react';
import { ActivityRow, Chip, Hint, Icon } from '@reno/ui';
import { serviceOf, type Action } from '@reno/core';
import { activityTime } from '@/lib/format';
import { useClaimPreview } from '../hooks/use-claim-preview';
import { snoozeText } from '../hooks/use-snooze';
import { rowPreview, rowStatus, rowTitle } from '../lib/row-status';

/** Pointing at a row's claim chip shows why the statement didn't hold, without opening the item. */
function ClaimEvidence({ item, children }: { item: Action; children: ReactElement }) {
  const { load, evidence } = useClaimPreview(item);
  return <Hint onOpenChange={load} label={!evidence ? 'Loading the evidence…' : !evidence.length ? 'Open the item to see the checks.'
    : <span className="evidenceTip">
      {evidence.map(({ id, quote, reasons }) => <span key={id} className="evidenceClaim">
        <span className="evidenceQuote">“{quote}”</span>
        {reasons.map((reason) => <span key={reason} className="evidenceReason"><Icon name="bad" size={13}/>{reason}</span>)}
      </span>)}
    </span>}>
    <span className="chipHint">{children}</span>
  </Hint>;
}

/** An item's problems as chips, most serious first (up to `limit`). Nothing for an everyday action. */
export function ActionStatus({ item, limit = 2, evidence = false }: { item: Action; limit?: number; evidence?: boolean }) {
  return <>{rowStatus(item).slice(0, limit).map(({ label, tone, claim }) => claim && evidence && item.claimCount
    ? <ClaimEvidence key={label} item={item}><Chip tone={tone}>{label}</Chip></ClaimEvidence>
    : <Chip key={label} tone={tone}>{label}</Chip>)}</>;
}

/** A note's first line with text, for the list's note mark. */
const firstLine = (text: string) => text.split('\n').map((line) => line.trim()).find(Boolean)?.slice(0, 140);

type FeedRowProps = {
  item: Action;
  active: boolean;
  selected: boolean;
  onOpen: () => void;
  /** Ctrl+click (⌘+click on a Mac) picks the row for a bulk action, like X; on a picked row, the blue tick drops it. */
  onSelect: () => void;
} & Omit<ComponentPropsWithoutRef<'button'>, 'title' | 'className' | 'onClick'>;

export const FeedRow = forwardRef<HTMLButtonElement, FeedRowProps>(function FeedRow({ item, active, selected, onOpen, onSelect, ...rest }, ref) {
  return <ActivityRow ref={ref} {...rest} id={`feed-${item.id}`} active={active} selected={selected} service={serviceOf(item)} title={rowTitle(item)}
    onClick={(event) => event.ctrlKey || event.metaKey || (selected && (event.target as Element).closest('.rowAvatar')) ? onSelect() : onOpen()}
    unread={!item.reviewed} time={activityTime(item.at)}
    preview={rowPreview(item)}
    note={item.note && firstLine(item.note.text)} snoozed={item.snoozed && `Snoozed ${snoozeText(item.snoozed)}`} status={<ActionStatus item={item} evidence/>}/>;
});
