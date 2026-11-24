import { Link } from 'react-router';
import { ActivityGroup, Button, Empty, RunGroup } from '@reno/ui';
import type { useInbox } from '../hooks/use-inbox';
import { PaginationTail } from '@/components/pagination-tail';
import { useCompactLayout } from '@/hooks/use-compact-layout';
import { useActivityList } from '../hooks/use-activity-list';
import { feedPageSize } from '../lib/filters';
import { FeedRow } from './feed-row';
import { SwipeRow } from './swipe-row';

type Inbox = ReturnType<typeof useInbox>;
export function ActivityList({ listRef, feed, filtered, selected, selectItem, selection, toggleSelect, groups, groupBy, isCollapsed, toggleGroup, reviewGroup, toggleReviewed, attention }:
  Pick<Inbox, 'feed' | 'filtered' | 'selected' | 'selectItem' | 'selection' | 'toggleSelect' | 'groups' | 'groupBy' | 'isCollapsed' | 'toggleGroup' | 'reviewGroup' | 'toggleReviewed'>
  & { attention: boolean; listRef?: (element: HTMLDivElement | null) => void }) {
  const { empty } = useActivityList({ feed, filtered, attention });
  // Phones get swipes; wider screens keep plain rows.
  const compact = useCompactLayout();
  const rows = (group: Inbox['groups'][number]) => group.rows.map(({ item, session }) => {
    const row = <FeedRow key={item.id} item={item} session={session} active={item.id === selected?.item.id} selected={selection.includes(item.id)}
      onOpen={() => selectItem(item)} onSelect={() => toggleSelect(item)}/>;
    return compact
      ? <SwipeRow key={item.id} reviewed={Boolean(item.reviewed)} onReview={() => toggleReviewed(item)} onOpen={() => selectItem(item)}>{row}</SwipeRow>
      : row;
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
