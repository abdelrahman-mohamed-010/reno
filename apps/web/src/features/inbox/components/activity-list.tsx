import { Link } from 'react-router';
import { ActivityGroup, Button, Empty, RunGroup } from '@reno/ui';
import type { useInbox } from '../hooks/use-inbox';
import { PaginationTail } from '@/components/pagination-tail';
import { useCompactLayout } from '@/hooks/use-compact-layout';
import { useActivityList } from '../hooks/use-activity-list';
import { useAttentionFlag } from '../hooks/use-attention-flag';
import { feedPageSize } from '../lib/filters';
import { FeedRow } from './feed-row';
import { ItemContextMenu } from './item-context-menu';
import { SwipeRow } from './swipe-row';

type Inbox = ReturnType<typeof useInbox>;
export function ActivityList({
  listRef, feed, filtered, selected, selectItem, selection, toggleSelect, groups, groupBy, isCollapsed, toggleGroup,
  reviewGroup, toggleReviewed, reviewMany, snoozeRow, wakeRow, copyRowLink, attention,
}:
  Pick<Inbox, 'feed' | 'filtered' | 'selected' | 'selectItem' | 'selection' | 'toggleSelect' | 'groups' | 'groupBy' | 'isCollapsed'
    | 'toggleGroup' | 'reviewGroup' | 'toggleReviewed' | 'reviewMany' | 'snoozeRow' | 'wakeRow' | 'copyRowLink'>
  & {
    attention: boolean;
    listRef?: (element: HTMLDivElement | null) => void;
  }) {
  const { empty } = useActivityList({ feed, filtered, attention });
  const compact = useCompactLayout();
  const flagFor = useAttentionFlag();
  const rows = (group: Inbox['groups'][number]) => group.rows.map(({ item }) => {
    const isSelected = selection.includes(item.id);
    const plain = <FeedRow key={item.id} item={item} active={item.id === selected?.item.id} selected={isSelected}
      onOpen={() => selectItem(item)} onSelect={() => toggleSelect(item)}/>;
    // Phones swipe instead: a long press there would fight the swipe.
    if (compact) return <SwipeRow key={item.id} reviewed={Boolean(item.reviewed)} onReview={() => toggleReviewed(item)} onOpen={() => selectItem(item)}>{plain}</SwipeRow>;
    return <ItemContextMenu key={item.id} item={item} handlers={{
      selectionCount: selection.length,
      selected: isSelected,
      onToggleReviewed: () => toggleReviewed(item),
      onReviewSelected: reviewMany,
      onToggleSelect: () => toggleSelect(item),
      onSnooze: (option) => snoozeRow(item, option),
      onWake: () => wakeRow(item),
      onCopyLink: () => copyRowLink(item),
      attention: flagFor(item),
    }}>{plain}</ItemContextMenu>;
  });

  return <div className="feedList" ref={listRef}>
    {empty && <Empty icon="inbox" title={empty.title}
      action={empty.action && <Button asChild><Link to={empty.action.href}>{empty.action.label}</Link></Button>}>
      {empty.description}
    </Empty>}
    {groups.map((group) => groupBy === 'day'
      ? <ActivityGroup key={group.key} title={group.title} count={group.rows.length}>{rows(group)}</ActivityGroup>
      : <RunGroup key={group.key} id={`${groupBy}-${group.key}`} title={group.title} detail={group.detail} count={group.rows.length}
        problems={group.problems} expanded={!isCollapsed(group)} onToggle={() => toggleGroup(group)} reviewed={group.unreviewed === 0}
        reviewLabel={`Mark ${groupBy === 'session' ? 'the session' : 'everything in'} ${group.title} reviewed`} onReview={() => reviewGroup(group)}>
        {rows(group)}
      </RunGroup>)}
    <PaginationTail status={feed.status} loadMore={feed.loadMore} size={feedPageSize}/>
  </div>;
}
