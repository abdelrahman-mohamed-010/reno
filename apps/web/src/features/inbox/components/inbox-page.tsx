import { ActivitySummary, Button, Icon, IconButton, Kbd } from '@reno/ui';
import { useShell } from '@/features/app-shell';
import { useCompactLayout } from '@/hooks/use-compact-layout';
import { sessionUrl, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import { useInbox } from '../hooks/use-inbox';
import { ActivityList } from './activity-list';
import { AppFilter, SessionFilter } from './feed-filters';
import { InboxLayout } from './inbox-layout';
import { ReviewPane } from './review-pane';

export function InboxPage({ attention }: { attention: boolean }) {
  const { workspaceId, snapshot } = useWorkspace();
  const { openNavigation, closeDetail } = useShell();
  const compact = useCompactLayout();
  const { feed, filterKey, apps, sessions, filtered, changeFilters, selected, pageIndex, loadingSelection, selectItem,
    move, markSelected, hasUnreviewed, markVisibleReviewed } = useInbox(attention);
  const viewTitle = attention ? 'Needs attention' : 'All actions';
  const summary = snapshot.activity;
  const count = feed.results.length;
  const exhausted = feed.status === 'Exhausted';

  return <InboxLayout compact={compact}
    list={<section className="inbox" aria-label={viewTitle}>
      <header className="inboxBar">
        <IconButton className="mobileOnly" icon="menu" label="Open navigation" onClick={openNavigation}/>
        <h1>{viewTitle} {feed.status !== 'LoadingFirstPage' && (count > 0 || exhausted) && <span>{count}{exhausted ? '' : '+'}</span>}</h1>
        <Button size="sm" variant="ghost" disabled={!hasUnreviewed} onClick={markVisibleReviewed}>
          <Icon name="checks" size={15}/>{exhausted ? 'Mark all reviewed' : 'Mark loaded reviewed'}
        </Button>
      </header>
      {summary && summary.total > 0 && <ActivitySummary {...summary}/>}
      <div className="filters">
        <AppFilter selected={apps} onChange={(next) => changeFilters('app', next)}/>
        <SessionFilter selected={sessions} onChange={(next) => changeFilters('session', next)} workspaceId={workspaceId}/>
        {filtered && <Button size="sm" variant="ghost" onClick={() => changeFilters()}>Clear filters</Button>}
      </div>
      <ActivityList key={filterKey} feed={feed} filtered={filtered} selected={selected} selectItem={selectItem} attention={attention}/>
      {count > 0 && <div className="keyFooter"><span><Kbd>J</Kbd><Kbd>K</Kbd> Move</span><span><Kbd>Enter</Kbd> Open</span><span><Kbd>E</Kbd> Review</span></div>}
    </section>}
    detail={<ReviewPane item={selected?.item} session={selected?.session} loading={loadingSelection || feed.status === 'LoadingFirstPage'}
      viewTitle={viewTitle} total={pageIndex < 0 ? 1 : count} index={Math.max(0, pageIndex)}
      sessionHref={selected && workspaceHref(sessionUrl(selected.item.sessionId), workspaceId)} onSessionLink={closeDetail}
      onMove={move} onBack={closeDetail} onReview={markSelected}/>}/>;
}
