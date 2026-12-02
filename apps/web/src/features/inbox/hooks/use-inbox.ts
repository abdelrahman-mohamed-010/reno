import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { useMutation, usePaginatedQuery, useQuery } from 'convex/react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { formatExport, needsAttention, type Action, type ExportFormat } from '@reno/core';
import { useCommandOverlay, useCommands, type Command } from '@/lib/commands';
import { useShell } from '@/features/app-shell';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { dayTitle, whenOf } from '@/lib/format';
import { withQuery, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import { useSearchTerm } from '@/hooks/use-search-term';
import { downloadFile } from '../lib/export';
import { advancedFilterKeys, dateFilterKeys, dateRange, feedPageSize, isApp, matchesAdvancedFilters, readAdvancedFilters, readDateFilter, viewName,
  type AdvancedFilterKey, type DateFilterValue } from '../lib/filters';
import { groupings, groupRows, nextToReview, type FeedGroup } from '../lib/grouping';
import { useGroupBy } from './use-group-by';
import { useReviewActions } from './use-review-actions';
import { useSaveView } from './use-save-view';
import { buildSnoozeOptions, type SnoozeOption } from './use-snooze';

export function useInbox(attention: boolean) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { showDetail, closeDetail } = useShell();
  const { workspaceId, toast, snapshot } = useWorkspace();
  const advance = snapshot.preferences.afterReview === 'next';
  const [query, setQuery] = useSearchParams();
  // Rows picked for a bulk action, kept only for the filters they were picked under.
  const [picked, setPicked] = useState<{ key: string; ids: string[] }>({ key: '', ids: [] });
  const [groupBy, setGroupBy] = useGroupBy();
  // Collapsed runs, as "session:<id>" or "repo:<name>". Days don't collapse.
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const mark = useReviewActions();
  const runSnooze = useMutation(api.inbox.snooze.snooze);
  const runUnsnooze = useMutation(api.inbox.snooze.unsnooze);
  const showOverlay = useCommandOverlay((state) => state.show);
  const apps = [...new Set(query.getAll('app').filter(isApp))].sort();
  const sessions = [...new Set(query.getAll('session').filter(Boolean))].sort();
  const search = query.get('q')?.slice(0, 240) ?? '';
  const term = useSearchTerm(search);
  const advanced = readAdvancedFilters(query);
  const date = readDateFilter(query);
  const range = dateRange(date);
  // What the list shows: also what "Delete reviewed" and "Delete all" cover.
  const listArgs = { workspaceId, attention, apps, sessions, search: term, ...advanced, ...range };
  const feed = usePaginatedQuery(api.inbox.items.list, listArgs, { initialNumItems: feedPageSize });
  const filterKey = JSON.stringify([pathname, apps, sessions, term, advanced, range]);
  const latestFilter = useRef(filterKey);
  useEffect(() => { latestFilter.current = filterKey; }, [filterKey]);
  // Items whose review is still saving, so a quick second E doesn't land back on one.
  const saving = useRef(new Set<string>());
  const selectedKey = query.get('item');
  const groups = groupRows(feed.results, groupBy).map((group) => groupBy === 'day' ? { ...group, title: dayTitle(group.latest) } : group);
  const isCollapsed = (group: FeedGroup) => groupBy !== 'day' && collapsed.includes(`${groupBy}:${group.key}`);
  // The rows in the order they're shown, without collapsed runs: what J, K and E move through.
  const visible = groups.flatMap((group) => isCollapsed(group) ? [] : group.rows);
  const listed = feed.results.find(({ item }) => item.id === selectedKey);
  const selectedIndex = visible.findIndex(({ item }) => item.id === selectedKey);
  // Watched while listed too, so an item that leaves the list, such as when reviewed, stays on screen without a flash.
  const pinned = useQuery(api.inbox.items.item, selectedKey ? { id: selectedKey, workspaceId } : 'skip');
  const loadingSelection = Boolean(selectedKey) && !listed && pinned === undefined;
  // Reviewed items leave Needs attention but stay open until you move on.
  const matchesFilters = pinned && matchesAdvancedFilters(pinned.item, advanced) && (!range || (pinned.item.at >= range.after && pinned.item.at < range.before))
    && (!attention || pinned.item.reviewed || needsAttention(pinned.item)) && (!apps.length || apps.includes(pinned.item.app)) &&
    (!sessions.length || sessions.includes(pinned.item.sessionId)) && (!term ||
      [pinned.item.title, pinned.item.destination, pinned.item.content, pinned.item.tool, pinned.item.error, pinned.session?.branch, pinned.item.note?.text]
        .some((value) => value?.toLowerCase().includes(term.toLowerCase())));
  const selected = listed ?? (loadingSelection ? undefined : matchesFilters ? pinned : visible[0] ?? feed.results[0]);
  const pageIndex = selectedIndex >= 0 ? selectedIndex : listed || matchesFilters ? -1 : 0;
  const filtered = Boolean(apps.length || sessions.length || search || date || advancedFilterKeys.some((key) => advanced[key]));
  const view = useSaveView(attention, viewName({ attention, apps, sessions, search, advanced, date }));
  const loaded = new Set(feed.results.map(({ item }) => item.id));
  const selection = picked.key === filterKey ? picked.ids.filter((id) => loaded.has(id)) : [];
  const selectedRows = selection.length ? feed.results.filter(({ item }) => selection.includes(item.id)) : [];
  const allLoadedSelected = feed.results.length > 0 && selection.length === feed.results.length;
  const bulkSnoozeOptions = buildSnoozeOptions({
    earliestAt: selectedRows.length ? Math.min(...selectedRows.map(({ item }) => item.at)) : undefined,
  });
  // Shift+E without a selection reviews the group the item shown is in.
  const current = selected && groups.find(({ rows }) => rows.some(({ item }) => item.id === selected.item.id));
  const groupLabel = !current ? '' : groupBy === 'session' ? `Mark the run ${current.title} reviewed` : groupBy === 'repo' ? `Mark all in ${current.title} reviewed`
    : `Mark all from ${current.title === 'Today' ? 'today' : current.title} reviewed`;

  function changeFilters(name?: 'q' | 'app' | 'session' | AdvancedFilterKey, values: string[] = []) {
    const next = new URLSearchParams(query);
    next.delete('item');
    for (const key of name ? [name] : ['q', 'app', 'session', ...advancedFilterKeys, ...dateFilterKeys]) next.delete(key);
    if (name) for (const value of values) if (value) next.append(name, value);
    setQuery(next, { replace: true });
    closeDetail();
  }

  function changeDate(value?: DateFilterValue) {
    const next = new URLSearchParams(query);
    next.delete('item');
    for (const key of dateFilterKeys) next.delete(key);
    if (value && 'preset' in value) next.set('when', value.preset);
    else if (value) { next.set('from', value.from); next.set('to', value.to); }
    setQuery(next, { replace: true });
    closeDetail();
  }

  function clearAdvancedFilters() {
    const next = new URLSearchParams(query);
    next.delete('item');
    for (const key of [...advancedFilterKeys, ...dateFilterKeys]) next.delete(key);
    setQuery(next, { replace: true });
    closeDetail();
  }

  function selectItem(item: Action, openOnMobile = true) {
    if (openOnMobile) showDetail();
    const next = new URLSearchParams(query);
    next.set('item', item.id);
    setQuery(next, { replace: true });
    const row = document.getElementById(`feed-${item.id}`);
    row?.scrollIntoView({ block: 'nearest' });
    // Keyboard focus follows the open row (J, K and the arrow keys), so its outline never stays on the row before.
    if (row && document.activeElement?.classList.contains('feedRow')) row.focus({ preventScroll: true });
  }

  /** Another item, from the session timeline: selected here when the list has it, otherwise opened under All actions. */
  function openItem(id: string) {
    const listed = feed.results.find(({ item }) => item.id === id)?.item;
    const next = new URLSearchParams(query);
    next.set('item', id);
    const href = listed ? withQuery(pathname, next) : workspaceHref(`/all?item=${encodeURIComponent(id)}`, workspaceId);
    return {
      href,
      onOpen(event: MouseEvent<HTMLAnchorElement>) {
        // A new tab or window opens the address as it is.
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        if (listed) selectItem(listed, false);
        else void navigate(href);
      },
    };
  }

  function move(amount: number) {
    const next = visible[pageIndex + amount];
    if (!next) return;
    // Moving with the keys: only the open row is shaded, not the row the resting mouse pointer happens to be over.
    document.querySelector('.feedList')?.setAttribute('data-keys', '');
    selectItem(next.item, false);
  }

  // The hover shade comes back as soon as the mouse moves.
  useEffect(() => {
    const showHover = () => document.querySelector('.feedList[data-keys]')?.removeAttribute('data-keys');
    window.addEventListener('mousemove', showHover);
    return () => window.removeEventListener('mousemove', showHover);
  }, []);

  /** For Undo in a toast: back to the item, unless the page or filters changed since. */
  function returnTo(item: Action) {
    const key = filterKey;
    return () => { if (latestFilter.current === key) selectItem(item, false); };
  }

  /** E: mark the item reviewed and, unless the person prefers to stay, open the next one to review. Again on a reviewed item unmarks it. */
  function reviewAndNext() {
    if (!selected) return;
    const { item } = selected;
    saving.current.add(item.id);
    void mark([item.id], !item.reviewed, returnTo(item)).finally(() => saving.current.delete(item.id));
    if (item.reviewed || !advance) return;
    const next = nextToReview(visible, item.id, saving.current);
    if (next) selectItem(next.item, false);
    else if (attention) closeDetail();
  }

  function toggleSelect(item: Action) {
    setPicked((current) => {
      const ids = current.key === filterKey ? current.ids : [];
      return { key: filterKey, ids: ids.includes(item.id) ? ids.filter((id) => id !== item.id) : [...ids, item.id] };
    });
  }
  const selectAllLoaded = () => setPicked({ key: filterKey, ids: feed.results.map(({ item }) => item.id) });
  const clearSelection = () => setPicked({ key: '', ids: [] });

  /** Shift+E: mark the selected rows reviewed, or with none selected, the whole group the item shown is in. */
  function reviewMany() {
    const rows = selection.length ? selectedRows : current?.rows ?? [];
    const ids = rows.filter(({ item }) => !item.reviewed).map(({ item }) => item.id);
    if (!ids.length) { toast(selection.length ? 'The selected items are already reviewed.' : 'Everything in this group is already reviewed.'); return; }
    void mark(ids, true);
    clearSelection();
  }

  /** Snoozed in Needs attention: it leaves the list, so the next item to review opens. Returns what Undo does to come back. */
  function afterSnooze(item: Action) {
    const back = returnTo(item);
    if (!attention) return back;
    const next = nextToReview(visible, item.id, saving.current);
    if (next) selectItem(next.item, false);
    else closeDetail();
    return back;
  }

  /** Bulk-snooze the currently selected rows with a single Undo toast. */
  function snoozeMany(option: SnoozeOption) {
    if (!selection.length) return;
    const ids = [...selection];
    const openAffected = Boolean(attention && selected && ids.includes(selected.item.id));
    const back = openAffected && selected ? returnTo(selected.item) : undefined;
    void runSnooze({ workspaceId, ids, until: option.until, untilChecks: option.untilChecks })
      .then(() => {
        clearSelection();
        if (openAffected) {
          const next = visible.find(({ item }) => !ids.includes(item.id) && !item.reviewed);
          if (next) selectItem(next.item, false);
          else closeDetail();
        }
        const label = ids.length === 1
          ? (option.until ? `Snoozed until ${whenOf(option.until)}` : 'Snoozed until its checks finish')
          : (option.until ? `Snoozed ${ids.length} items until ${whenOf(option.until)}` : `Snoozed ${ids.length} items until checks finish`);
        toast(label, {
          label: 'Undo',
          run: () => void runUnsnooze({ workspaceId, ids })
            .then(() => { back?.(); })
            .catch((error) => toast(readableError(error))),
        });
      })
      .catch((error) => toast(readableError(error)));
  }

  /** Row right-click snooze: acts on the whole selection when the right-clicked row is part of a multi-selection. */
  function snoozeRow(item: Action, option: SnoozeOption) {
    if (selection.length > 1 && selection.includes(item.id)) {
      snoozeMany(option);
      return;
    }
    void runSnooze({ workspaceId, ids: [item.id], until: option.until, untilChecks: option.untilChecks })
      .then(() => {
        const back = selected?.item.id === item.id ? afterSnooze(item) : undefined;
        toast(option.until ? `Snoozed until ${whenOf(option.until)}` : 'Snoozed until its checks finish', {
          label: 'Undo',
          run: () => void runUnsnooze({ workspaceId, ids: [item.id] })
            .then(() => { back?.(); })
            .catch((error) => toast(readableError(error))),
        });
      })
      .catch((error) => toast(readableError(error)));
  }

  function wakeRow(item: Action) {
    void runUnsnooze({ workspaceId, ids: [item.id] })
      .then(() => toast('Back in Needs attention'))
      .catch((error) => toast(readableError(error)));
  }

  function copyRowLink(item: Action) {
    const url = new URL(workspaceHref(`/actions/${encodeURIComponent(item.id)}`, workspaceId), window.location.origin).href;
    void navigator.clipboard.writeText(url)
      .then(() => toast('Review link copied'))
      .catch(() => toast('Reno couldn’t copy to the clipboard.'));
  }

  function exportSelected(format: ExportFormat, viewLabel: string) {
    if (!selectedRows.length) return;
    const result = formatExport(selectedRows, { format, view: `${viewLabel} selected` });
    downloadFile(result.content, result.filename, result.mimeType);
    toast(`Exported ${result.count} ${result.count === 1 ? 'item' : 'items'} as ${format.toUpperCase()}`);
  }

  /** The check on a run's header: everything loaded in it, reviewed. */
  const reviewGroup = (group: FeedGroup) => void mark(group.rows.filter(({ item }) => !item.reviewed).map(({ item }) => item.id), true);
  const toggleGroup = (group: FeedGroup) => {
    const key = `${groupBy}:${group.key}`;
    setCollapsed((keys) => keys.includes(key) ? keys.filter((other) => other !== key) : [...keys, key]);
  };

  function openSelected() {
    if (!selected) return;
    selectItem(selected.item);
    document.querySelector<HTMLElement>('.detailTools button')?.focus();
  }

  const unreviewed = feed.results.filter(({ item }) => !item.reviewed).map(({ item }) => item.id);
  const markLoadedReviewed = () => void mark(unreviewed, true);
  const exhausted = feed.status === 'Exhausted';
  const isPicked = Boolean(selected && selection.includes(selected.item.id));
  useCommands('inbox', [
    { id: 'inbox.open', group: 'Inbox', label: 'Open the item', keys: 'enter', hidden: true, run: openSelected },
    ...selected ? [{ id: 'inbox.select', group: 'Inbox', label: isPicked ? 'Deselect this item' : 'Select this item', icon: 'select', keys: 'x',
      run: () => toggleSelect(selected.item) } satisfies Command] : [],
    ...feed.results.length > 1 && !allLoadedSelected ? [{ id: 'inbox.selectAll', group: 'Inbox', label: `Select all ${feed.results.length} loaded items`, icon: 'select', keywords: ['bulk'],
      run: selectAllLoaded } satisfies Command] : [],
    ...selection.length || current ? [{ id: 'inbox.reviewMany', group: 'Inbox', icon: 'checks', keys: 'shift+e', keywords: ['bulk', 'group'],
      label: selection.length ? `Mark ${selection.length} selected reviewed` : groupLabel, run: reviewMany } satisfies Command] : [],
    ...selection.length ? [{ id: 'inbox.clearSelection', group: 'Inbox', label: 'Clear the selection', icon: 'x', keys: 'escape',
      run: clearSelection } satisfies Command] : [],
    ...unreviewed.length ? [{ id: 'inbox.reviewLoaded', group: 'Inbox', label: exhausted ? 'Mark all reviewed' : 'Mark these reviewed', icon: 'checks',
      run: markLoadedReviewed } satisfies Command] : [],
    ...filtered ? [{ id: 'inbox.clearFilters', group: 'Inbox', label: 'Clear filters', icon: 'filters', run: () => changeFilters() } satisfies Command] : [],
    ...groupings.filter(({ value }) => value !== groupBy).map(({ value, label, icon }): Command => ({
      id: `inbox.group.${value}`, group: 'Inbox', icon, label: `Group by ${label.toLowerCase()}`, keywords: ['group', 'runs'], run: () => setGroupBy(value),
    })),
  ]);

  return {
    feed, listArgs, filterKey, apps, sessions, search, advanced, date, filtered, changeFilters, changeDate, clearAdvancedFilters, selected,
    /** The person opened this item (a click, J or K, a link), rather than the pane showing the first item on its own. */
    chosen: Boolean(selectedKey) && selected?.item.id === selectedKey,
    pageIndex, shown: visible.length, loadingSelection, selectItem, openItem, move,
    view, afterSnooze, reviewAndNext, toggleReviewed: (item: Action) => void mark([item.id], !item.reviewed),
    selection, allLoadedSelected, toggleSelect, selectAllLoaded, clearSelection, reviewMany,
    bulkSnoozeOptions, snoozeMany, snoozeRow, wakeRow, copyRowLink, exportSelected,
    groups, groupBy, setGroupBy, isCollapsed, toggleGroup, reviewGroup, showItem: showDetail, showShortcuts: () => showOverlay('shortcuts'),
    hasUnreviewed: unreviewed.length > 0, markLoadedReviewed, advance, shortcuts: snapshot.preferences.shortcuts, density: snapshot.preferences.density,
  };
}
