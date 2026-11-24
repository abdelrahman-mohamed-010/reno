import { useEffect, useState, type MouseEvent } from 'react';
import { usePaginatedQuery, useQuery } from 'convex/react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { needsAttention, type Action } from '@reno/core';
import { useCommandOverlay, useCommands, type Command } from '@/lib/commands';
import { useShell } from '@/features/app-shell';
import { api } from '@/lib/convex';
import { dayTitle } from '@/lib/format';
import { withQuery, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import { useSearchTerm } from '@/hooks/use-search-term';
import { advancedFilterKeys, dateFilterKeys, dateRange, feedPageSize, isApp, matchesAdvancedFilters, readAdvancedFilters, readDateFilter, viewName,
  type AdvancedFilterKey, type DateFilterValue } from '../lib/filters';
import { groupings, groupRows, nextToReview, type FeedGroup } from '../lib/grouping';
import { useGroupBy } from './use-group-by';
import { useReviewActions } from './use-review-actions';
import { useSaveView } from './use-save-view';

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
  const showOverlay = useCommandOverlay((state) => state.show);
  const apps = [...new Set(query.getAll('app').filter(isApp))].sort();
  const sessions = [...new Set(query.getAll('session').filter(Boolean))].sort();
  const search = query.get('q')?.slice(0, 240) ?? '';
  const term = useSearchTerm(search);
  const advanced = readAdvancedFilters(query);
  const date = readDateFilter(query);
  const range = dateRange(date);
  const feed = usePaginatedQuery(api.inbox.items.list, { workspaceId, attention, apps, sessions, search: term, ...advanced, ...range }, { initialNumItems: feedPageSize });
  const filterKey = JSON.stringify([pathname, apps, sessions, term, advanced, range]);
  const selectedKey = query.get('item');
  // Actions that arrive while you review wait behind a "new" pill, so rows don't move under you.
  const [shownUntil, setShownUntil] = useState<{ key: string; at: number }>();
  const anchor = shownUntil?.key === filterKey ? shownUntil.at : undefined;
  const newest = feed.results[0]?.item.at;
  const held = anchor === undefined ? [] : feed.results.filter(({ item }) => item.at > anchor);
  const results = held.length ? feed.results.filter(({ item }) => item.at <= anchor!) : feed.results;
  const showNew = () => setShownUntil({ key: filterKey, at: newest ?? Date.now() });
  // Starts once the first page is in. New items show at once when nothing else is listed, or when one is opened.
  const reveal = feed.status !== 'LoadingFirstPage' && (anchor === undefined || (held.length > 0 && (!results.length || held.some(({ item }) => item.id === selectedKey))));
  useEffect(() => { if (reveal) setShownUntil({ key: filterKey, at: newest ?? Date.now() }); }, [reveal, filterKey, newest]);
  const groups = groupRows(results, groupBy).map((group) => groupBy === 'day' ? { ...group, title: dayTitle(group.latest) } : group);
  const isCollapsed = (group: FeedGroup) => groupBy !== 'day' && collapsed.includes(`${groupBy}:${group.key}`);
  // The rows in the order they're shown, without collapsed runs: what J, K and E move through.
  const visible = groups.flatMap((group) => isCollapsed(group) ? [] : group.rows);
  const listed = feed.results.find(({ item }) => item.id === selectedKey);
  const selectedIndex = visible.findIndex(({ item }) => item.id === selectedKey);
  const pinnedId = listed ? null : selectedKey;
  const pinned = useQuery(api.inbox.items.item, pinnedId ? { id: pinnedId, workspaceId } : 'skip');
  const loadingSelection = Boolean(pinnedId) && pinned === undefined;
  const matchesFilters = pinned && matchesAdvancedFilters(pinned.item, advanced) && (!range || (pinned.item.at >= range.after && pinned.item.at < range.before)) && (!attention || needsAttention(pinned.item)) && (!apps.length || apps.includes(pinned.item.app)) &&
    (!sessions.length || sessions.includes(pinned.item.sessionId)) && (!term ||
      [pinned.item.title, pinned.item.destination, pinned.item.content, pinned.item.tool, pinned.item.error, pinned.session?.branch, pinned.item.note?.text]
        .some((value) => value?.toLowerCase().includes(term.toLowerCase())));
  const selected = listed ?? (loadingSelection ? undefined : matchesFilters ? pinned : visible[0] ?? results[0]);
  const pageIndex = selectedIndex >= 0 ? selectedIndex : listed || matchesFilters ? -1 : 0;
  const filtered = Boolean(apps.length || sessions.length || search || date || advancedFilterKeys.some((key) => advanced[key]));
  const view = useSaveView(attention, viewName({ attention, apps, sessions, search, advanced, date }));
  const loaded = new Set(feed.results.map(({ item }) => item.id));
  const selection = picked.key === filterKey ? picked.ids.filter((id) => loaded.has(id)) : [];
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
    document.getElementById(`feed-${item.id}`)?.scrollIntoView({ block: 'nearest' });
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
    if (next) selectItem(next.item, false);
  }

  /** E: mark the item reviewed and, unless the person prefers to stay, open the next one to review. Again on a reviewed item unmarks it. */
  function reviewAndNext() {
    if (!selected) return;
    const { item } = selected;
    // Undo in the toast also brings the item back.
    void mark([item.id], !item.reviewed, () => selectItem(item, false));
    if (item.reviewed || !advance) return;
    const next = nextToReview(visible, item.id);
    if (next) selectItem(next.item, false);
    else if (attention) closeDetail();
  }

  function toggleSelect(item: Action) {
    setPicked((current) => {
      const ids = current.key === filterKey ? current.ids : [];
      return { key: filterKey, ids: ids.includes(item.id) ? ids.filter((id) => id !== item.id) : [...ids, item.id] };
    });
  }
  const clearSelection = () => setPicked({ key: '', ids: [] });

  /** Shift+E: mark the selected rows reviewed, or with none selected, the whole group the item shown is in. */
  function reviewMany() {
    const rows = selection.length ? results.filter(({ item }) => selection.includes(item.id)) : current?.rows ?? [];
    const ids = rows.filter(({ item }) => !item.reviewed).map(({ item }) => item.id);
    if (!ids.length) { toast(selection.length ? 'The selected items are already reviewed.' : 'Everything in this group is already reviewed.'); return; }
    void mark(ids, true);
    clearSelection();
  }

  /** Snoozed in Needs attention: it leaves the list, so the next item to review opens. */
  function afterSnooze(item: Action) {
    if (!attention) return;
    const next = nextToReview(visible, item.id);
    if (next) selectItem(next.item, false);
    else closeDetail();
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
    document.querySelector<HTMLElement>('.reviewFooter button')?.focus();
  }

  const unreviewed = results.filter(({ item }) => !item.reviewed).map(({ item }) => item.id);
  const markVisibleReviewed = () => void mark(unreviewed, true);
  const exhausted = feed.status === 'Exhausted';
  const isPicked = Boolean(selected && selection.includes(selected.item.id));
  useCommands('inbox', [
    { id: 'inbox.open', group: 'Inbox', label: 'Open the item', keys: 'enter', hidden: true, run: openSelected },
    ...selected ? [
      { id: 'inbox.select', group: 'Inbox', label: isPicked ? 'Deselect this item' : 'Select this item', icon: 'select', keys: 'x',
        run: () => toggleSelect(selected.item) },
      { id: 'inbox.reviewMany', group: 'Inbox', icon: 'checks', keys: 'shift+e', keywords: ['bulk', 'group'],
        label: selection.length ? `Mark ${selection.length} selected reviewed` : groupLabel,
        run: reviewMany },
    ] satisfies Command[] : [],
    ...selection.length ? [{ id: 'inbox.clearSelection', group: 'Inbox', label: 'Clear the selection', icon: 'x', keys: 'escape', run: clearSelection } satisfies Command] : [],
    ...unreviewed.length ? [{ id: 'inbox.reviewLoaded', group: 'Inbox', label: exhausted ? 'Mark all reviewed' : 'Mark loaded reviewed', icon: 'checks',
      run: markVisibleReviewed } satisfies Command] : [],
    ...filtered ? [{ id: 'inbox.clearFilters', group: 'Inbox', label: 'Clear filters', icon: 'filters', run: () => changeFilters() } satisfies Command] : [],
    ...groupings.filter(({ value }) => value !== groupBy).map(({ value, label, icon }): Command => ({
      id: `inbox.group.${value}`, group: 'Inbox', icon, label: `Group by ${label.toLowerCase()}`, keywords: ['group', 'runs'], run: () => setGroupBy(value),
    })),
  ]);

  return {
    feed, filterKey, apps, sessions, search, advanced, date, filtered, changeFilters, changeDate, clearAdvancedFilters, selected, pageIndex, loadingSelection, selectItem, openItem, move,
    view, held: held.length, showNew, afterSnooze, reviewAndNext, toggleReviewed: (item: Action) => void mark([item.id], !item.reviewed), selection, toggleSelect, clearSelection, reviewMany, groups, groupBy, setGroupBy, isCollapsed, toggleGroup, reviewGroup, showItem: showDetail, showShortcuts: () => showOverlay('shortcuts'),
    hasUnreviewed: unreviewed.length > 0, markVisibleReviewed, advance, shortcuts: snapshot.preferences.shortcuts, density: snapshot.preferences.density,
  };
}
