import { Link } from 'react-router';
import { ActivityGroup, Button, Empty } from '@reno/ui';
import type { useInbox } from '../hooks/use-inbox';
import { PaginationTail } from '@/components/pagination-tail';
import { useActivityList } from '../hooks/use-activity-list';
import { feedPageSize } from '../lib/filters';
import { FeedRow } from './feed-row';

type Inbox = ReturnType<typeof useInbox>;
export function ActivityList({ feed, filtered, selected, selectItem, selection, toggleSelect, attention }:
  Pick<Inbox, 'feed' | 'filtered' | 'selected' | 'selectItem' | 'selection' | 'toggleSelect'> & { attention: boolean }) {
  const { groups, empty } = useActivityList({ feed, filtered, attention });

  return <div className="feedList">
    {empty && <Empty icon="inbox" title={empty.title}
      action={empty.action && <Button asChild><Link to={empty.action.href}>{empty.action.label}</Link></Button>}>
      {empty.description}
    </Empty>}
    {groups.map(({ day, rows, title }) => <ActivityGroup title={title} count={rows.length} key={day}>
      {rows.map(({ item, session }) => <FeedRow key={item.id} item={item} session={session} active={item.id === selected?.item.id}
        selected={selection.includes(item.id)} onOpen={() => selectItem(item)} onSelect={() => toggleSelect(item)}/>)}
    </ActivityGroup>)}
    <PaginationTail status={feed.status} loadMore={feed.loadMore} size={feedPageSize}/>
  </div>;
}
