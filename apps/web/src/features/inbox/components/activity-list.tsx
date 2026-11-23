import { Link } from 'react-router';
import { ActivityGroup, Button, Empty, RunGroup } from '@reno/ui';
import type { useInbox } from '../hooks/use-inbox';
import { PaginationTail } from '@/components/pagination-tail';
import { useActivityList } from '../hooks/use-activity-list';
import { feedPageSize } from '../lib/filters';
import { FeedRow } from './feed-row';

type Inbox = ReturnType<typeof useInbox>;
export function ActivityList({ feed, filtered, selected, selectItem, selection, toggleSelect, groups, groupBy, isCollapsed, toggleGroup, reviewGroup, attention }:
  Pick<Inbox, 'feed' | 'filtered' | 'selected' | 'selectItem' | 'selection' | 'toggleSelect' | 'groups' | 'groupBy' | 'isCollapsed' | 'toggleGroup' | 'reviewGroup'>
  & { attention: boolean }) {
  const { empty } = useActivityList({ feed, filtered, attention });
  const rows = (group: Inbox['groups'][number]) => group.rows.map(({ item, session }) => <FeedRow key={item.id} item={item} session={session}
    active={item.id === selected?.item.id} selected={selection.includes(item.id)} onOpen={() => selectItem(item)} onSelect={() => toggleSelect(item)}/>);

  return <div className="feedList">
    {empty && <Empty icon="inbox" title={empty.title}
      action={empty.action && <Button asChild><Link to={empty.action.href}>{empty.action.label}</Link></Button>}>
      {empty.description}
    </Empty>}
    {groups.map((group) => groupBy === 'day'
      ? <ActivityGroup key={group.key} title={group.title} count={group.rows.length}>{rows(group)}</ActivityGroup>
      : <RunGroup key={group.key} id={`${groupBy}-${group.key}`} title={group.title} detail={group.detail} count={group.rows.length}
        problems={group.problems} expanded={!isCollapsed(group)} onToggle={() => toggleGroup(group)} reviewed={group.unreviewed === 0}
        reviewLabel={groupBy === 'session' ? 'Mark this session reviewed' : 'Mark this repository reviewed'} onReview={() => reviewGroup(group)}>
        {rows(group)}
      </RunGroup>)}
    <PaginationTail status={feed.status} loadMore={feed.loadMore} size={feedPageSize}/>
  </div>;
}
