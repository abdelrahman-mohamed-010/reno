import {
  Button, Field, Form, FormActions, GroupByMenu, Hint, Icon, IconButton, Input, Keys, Logo, Menu, MenuContent, MenuItem, MenuLabel, MenuPortal, MenuTrigger,
  Popover, PopoverContent, PopoverPortal, PopoverTrigger,
} from '@reno/ui';
import { useListDelete } from '../hooks/use-list-delete';
import { useListExport } from '../hooks/use-list-export';
import { ListMenu } from './list-menu';
import { useShell } from '@/features/app-shell';
import { useCompactLayout } from '@/hooks/use-compact-layout';
import { sessionUrl, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import { useInbox } from '../hooks/use-inbox';
import { useNewAbove } from '../hooks/use-new-above';
import { groupings } from '../lib/grouping';
import { ActivityList } from './activity-list';
import { FeedFilterChips, FeedFilterMenu } from './feed-filters';
import { useReviewLayout } from '../hooks/use-review-layout';
import { InboxLayout } from './inbox-layout';
import { ReviewPane } from './review-pane';

export function InboxPage({ attention }: { attention: boolean }) {
  const { workspaceId, snapshot } = useWorkspace();
  const { openNavigation, closeDetail, sidebarHidden, toggleSidebar } = useShell();
  const compact = useCompactLayout();
  const layout = useReviewLayout();
  const { feed, listArgs, filterKey, apps, sessions, search, advanced, date, filtered, changeFilters, changeDate, clearAdvancedFilters, selected, pageIndex, shown, loadingSelection, selectItem,
    openItem, move, reviewAndNext, toggleReviewed, selection, allLoadedSelected, toggleSelect, selectAllLoaded, clearSelection, reviewMany,
    bulkSnoozeOptions, snoozeMany, snoozeRow, wakeRow, copyRowLink, exportSelected, groups, groupBy, setGroupBy, isCollapsed, toggleGroup, reviewGroup,
    showItem, showShortcuts, hasUnreviewed, markLoadedReviewed, advance, shortcuts, density, afterSnooze, view, chosen } = useInbox(attention);
  const above = useNewAbove(feed.results, filterKey);
  const viewTitle = attention ? 'Needs attention' : 'All actions';
  const count = feed.results.length;
  const exhausted = feed.status === 'Exhausted';
  // One meaning for every count: how many there are, never how many happen to be loaded. Needs attention says the same
  // number as the sidebar; a list still loading more says nothing rather than "24+".
  const unread = snapshot.unread;
  const total = feed.status === 'LoadingFirstPage' ? undefined : exhausted ? (count || undefined)
    : attention && !filtered && !view.current && unread?.attention ? `${unread.attention}${unread.partial ? '+' : ''}` : undefined;

  const listName = view.current?.name ?? viewTitle;
  const filters = { attention, apps, sessions, search, advanced, date, workspaceId, changeFilters, changeDate, clearAdvancedFilters };
  const reviewLabel = exhausted ? 'Mark all reviewed' : 'Mark these reviewed';
  const empty = exhausted && count === 0;
  const cleanup = useListDelete(listArgs, { where: filtered ? 'that match your filters' : `in ${listName}`, empty });
  const exporter = useListExport(listArgs, { view: listName, empty });

  return <InboxLayout compact={compact} expanded={layout.expanded} listPanel={layout.listPanel} onListResize={layout.resizeList}
    list={<section className="inbox" data-density={density} aria-label={viewTitle}>
      {/* The title with its menu, and the list's tools at the end: no row of filters until one is on. */}
      <header className="inboxBar">
        <IconButton className="mobileOnly" icon="menu" label="Open navigation" onClick={openNavigation}/>
        <h1>{listName} {total !== undefined && <span>{total}</span>}</h1>
        <ListMenu cleanup={cleanup} review={{ label: reviewLabel, enabled: hasUnreviewed, run: markLoadedReviewed }} onExport={exporter}/>
        <span className="inboxTools">
          <IconButton icon="checks" label={reviewLabel} aria-disabled={!hasUnreviewed || undefined} onClick={hasUnreviewed ? markLoadedReviewed : undefined}/>
          <FeedFilterMenu {...filters}/>
          <GroupByMenu value={groupBy} options={groupings} fallback="day" onChange={setGroupBy}/>
        </span>
      </header>
      {filtered && <div className="filters" role="group" aria-label="Filters on">
        <FeedFilterChips {...filters}/>
        <span className="filterEnd">
          <Button size="sm" variant="ghost" onClick={() => changeFilters()}>Clear</Button>
          {!view.current && <Popover open={view.open} onOpenChange={view.setOpen}>
            <PopoverTrigger asChild><Button size="sm" variant="ghost"><Icon name="plus" size={13}/>Save view</Button></PopoverTrigger>
            <PopoverPortal><PopoverContent align="end" sideOffset={6} className="viewPopover">
              <Form onSubmit={view.submit}>
                <Field label="View name" description="It shows in the sidebar under Views, with these filters.">
                  <Input value={view.name} maxLength={48} autoFocus onChange={(event) => view.setName(event.target.value)}/>
                </Field>
                <FormActions><Button type="submit" size="sm" variant="primary" disabled={!view.name.trim() || view.saving}>Save view</Button></FormActions>
              </Form>
            </PopoverContent></PopoverPortal>
          </Popover>}
        </span>
      </div>}
      {above.count > 0 && <div className="newPillSpot"><Button size="sm" variant="primary" className="newPill" onClick={above.toTop}>
        <Icon name="arrowUp" size={13}/>{above.count} new {above.count === 1 ? 'action' : 'actions'}
      </Button></div>}
      <ActivityList key={filterKey} listRef={above.ref} feed={feed} filtered={filtered} selected={selected} selectItem={selectItem} selection={selection} toggleSelect={toggleSelect}
        groups={groups} groupBy={groupBy} isCollapsed={isCollapsed} toggleGroup={toggleGroup} reviewGroup={reviewGroup} toggleReviewed={toggleReviewed}
        reviewMany={reviewMany} snoozeRow={snoozeRow} wakeRow={wakeRow} copyRowLink={copyRowLink} attention={attention}/>
      {/* The keys stay in place, hidden, while the selection's dock floats over the list: nothing below it moves. */}
      {count > 0 && <div className="keyFooter" data-hidden={selection.length > 0 || undefined} aria-hidden={selection.length > 0 || undefined}>
        {shortcuts && <><span><Keys keys="j"/><Keys keys="k"/> Move</span><span><Keys keys="e"/> Review</span><span><Keys keys="x"/> Select</span></>}
        <Hint label="All keyboard shortcuts" keys="shift+slash">
          <Button size="sm" variant="ghost" tabIndex={selection.length > 0 ? -1 : undefined} onClick={showShortcuts}><Icon name="keyboard" size={14}/>Shortcuts</Button>
        </Hint>
      </div>}
      {selection.length > 0 && <div className="bulkDock" role="region" aria-label="Selection">
        <span className="bulkDockStatus" role="status"><span className="bulkDockCount">{selection.length}</span>selected</span>
        {!allLoadedSelected && count > selection.length && <Button size="sm" variant="ghost" className="bulkDockQuiet" onClick={selectAllLoaded}>
          {total === count ? `Select all ${count}` : `Select ${count} loaded`}
        </Button>}
        <span className="bulkDockSep" aria-hidden="true"/>
        <Hint label="Mark the selected items reviewed" keys="shift+e">
          <Button size="sm" variant="primary" onClick={reviewMany}>Mark reviewed</Button>
        </Hint>
        {/* Icons, like the item's toolbar, so the dock fits the list at its usual width; Clear sits with them. */}
        <Menu modal={false}>
          <Hint label="Snooze the selected items">
            <MenuTrigger asChild><Button variant="ghost" className="uiIconButton" aria-label="Snooze the selected items"><Icon name="snooze"/></Button></MenuTrigger>
          </Hint>
          <MenuPortal><MenuContent align="center" side="top" sideOffset={8} className="uiSelectContent min-w-56">
            <MenuLabel className="px-2 py-1.5 text-sm text-ink-3">Back in Needs attention</MenuLabel>
            {bulkSnoozeOptions.map((option) => <MenuItem key={option.id} className="uiSelectItem" disabled={option.disabled} onSelect={() => snoozeMany(option)}>
              <span className="grow">{option.label}</span><span className="text-ink-3">{option.detail}</span>
            </MenuItem>)}
          </MenuContent></MenuPortal>
        </Menu>
        <Menu modal={false}>
          <Hint label="Export the selected items">
            <MenuTrigger asChild><Button variant="ghost" className="uiIconButton" aria-label="Export the selected items"><Icon name="download"/></Button></MenuTrigger>
          </Hint>
          <MenuPortal><MenuContent align="center" side="top" sideOffset={8} className="uiSelectContent min-w-44">
            <MenuItem className="uiSelectItem" onSelect={() => exportSelected('csv', listName)}><Logo name="csv" size={14}/>CSV</MenuItem>
            <MenuItem className="uiSelectItem" onSelect={() => exportSelected('json', listName)}><Logo name="json" size={14}/>JSON</MenuItem>
          </MenuContent></MenuPortal>
        </Menu>
        <IconButton size="sm" icon="x" label="Clear the selection" keys="escape" onClick={clearSelection}/>
      </div>}
    </section>}
    detail={<ReviewPane item={selected?.item} session={selected?.session} loading={loadingSelection || feed.status === 'LoadingFirstPage'}
      viewTitle={viewTitle} pager={{ index: Math.max(0, pageIndex), total: pageIndex < 0 ? 1 : shown, onMove: move }}
      sessionHref={selected && workspaceHref(sessionUrl(selected.item.sessionId), workspaceId)} onSessionLink={closeDetail}
      openItem={openItem} advance={advance} markOnView={chosen} onBack={closeDetail} onReview={reviewAndNext} onShow={showItem} onSnoozed={afterSnooze}
      expanded={sidebarHidden} onExpand={compact ? undefined : toggleSidebar}/>}/>;
}
