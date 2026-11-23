import { ActivitySummary, Button, Icon, IconButton, Kbd } from '@reno/ui';
import { useShell } from '@/features/app-shell';
import { useCompactLayout } from '@/hooks/use-compact-layout';
import { sessionUrl, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import { useInbox } from '../hooks/use-inbox';
import { ActivityList } from './activity-list';
import { AdvancedFilters, AppFilter, SessionFilter } from './feed-filters';
import { useReviewLayout } from '../hooks/use-review-layout';
import { InboxLayout } from './inbox-layout';
import { ReviewPane } from './review-pane';

export function InboxPage({ attention }: { attention: boolean }) {
  const { workspaceId, snapshot } = useWorkspace();
  const { openNavigation, closeDetail, sidebarHidden, toggleSidebar } = useShell();
  const compact = useCompactLayout();
  const layout = useReviewLayout();
  const { feed, filterKey, apps, sessions, advanced, date, filtered, changeFilters, changeDate, clearAdvancedFilters, selected, pageIndex, loadingSelection, selectItem,
    openItem, noteRequest, move, markSelected, hasUnreviewed, markVisibleReviewed } = useInbox(attention);
  const viewTitle = attention ? 'Needs attention' : 'All actions';
  const summary = snapshot.activity;
  const count = feed.results.length;
  const exhausted = feed.status === 'Exhausted';

  return <InboxLayout compact={compact} expanded={layout.expanded} listPanel={layout.listPanel} onListResize={layout.resizeList}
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
        <AdvancedFilters values={advanced} date={date} onChange={changeFilters} onDateChange={changeDate} onClear={clearAdvancedFilters}/>
        {filtered && <Button size="sm" variant="ghost" onClick={() => changeFilters()}>Clear filters</Button>}
      </div>
      <ActivityList key={filterKey} feed={feed} filtered={filtered} selected={selected} selectItem={selectItem} attention={attention}/>
      {count > 0 && <div className="keyFooter"><span><Kbd>J</Kbd><Kbd>K</Kbd> Move</span><span><Kbd>Enter</Kbd> Open</span><span><Kbd>E</Kbd> Review</span><span><Kbd>N</Kbd> Note</span></div>}
    </section>}
    detail={<ReviewPane item={selected?.item} session={selected?.session} loading={loadingSelection || feed.status === 'LoadingFirstPage'}
      viewTitle={viewTitle} total={pageIndex < 0 ? 1 : count} index={Math.max(0, pageIndex)}
      sessionHref={selected && workspaceHref(sessionUrl(selected.item.sessionId), workspaceId)} onSessionLink={closeDetail}
      openItem={openItem} noteRequest={noteRequest} onMove={move} onBack={closeDetail} onReview={markSelected}
      expanded={sidebarHidden} onExpand={compact ? undefined : toggleSidebar}/>}/>;
}
