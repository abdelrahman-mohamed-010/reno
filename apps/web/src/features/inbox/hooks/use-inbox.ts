import { useState, type MouseEvent } from 'react';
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
import { advancedFilterKeys, dateFilterKeys, dateRange, feedPageSize, isApp, matchesAdvancedFilters, readAdvancedFilters, readDateFilter,
  type AdvancedFilterKey, type DateFilterValue } from '../lib/filters';
import { useReviewActions } from './use-review-actions';

export function useInbox(attention: boolean) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { showDetail, closeDetail } = useShell();
  const { workspaceId, toast } = useWorkspace();
  const [query, setQuery] = useSearchParams();
  // Rows picked for a bulk action, kept only for the filters they were picked under.
  const [picked, setPicked] = useState<{ key: string; ids: string[] }>({ key: '', ids: [] });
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
  const selectedIndex = feed.results.findIndex(({ item }) => item.id === selectedKey);
  const pinnedId = selectedIndex < 0 ? selectedKey : null;
  const pinned = useQuery(api.inbox.items.item, pinnedId ? { id: pinnedId, workspaceId } : 'skip');
  const loadingSelection = Boolean(pinnedId) && pinned === undefined;
  const matchesFilters = pinned && matchesAdvancedFilters(pinned.item, advanced) && (!range || (pinned.item.at >= range.after && pinned.item.at < range.before)) && (!attention || needsAttention(pinned.item)) && (!apps.length || apps.includes(pinned.item.app)) &&
    (!sessions.length || sessions.includes(pinned.item.sessionId)) && (!term ||
      [pinned.item.title, pinned.item.destination, pinned.item.content, pinned.item.tool, pinned.item.error, pinned.session?.branch, pinned.item.note?.text]
        .some((value) => value?.toLowerCase().includes(term.toLowerCase())));
  const selected = selectedIndex >= 0 ? feed.results[selectedIndex] : loadingSelection ? undefined : matchesFilters ? pinned : feed.results[0];
  const pageIndex = selectedIndex >= 0 ? selectedIndex : matchesFilters ? -1 : 0;
  const filtered = Boolean(apps.length || sessions.length || search || date || advancedFilterKeys.some((key) => advanced[key]));
  const loaded = new Set(feed.results.map(({ item }) => item.id));
  const selection = picked.key === filterKey ? picked.ids.filter((id) => loaded.has(id)) : [];
  // Shift+E without a selection reviews the group the item shown is in.
  const groupTitle = selected && dayTitle(selected.item.at);
  const group = selected ? feed.results.filter(({ item }) => dayTitle(item.at) === groupTitle) : [];

  function changeFilters(name?: 'app' | 'session' | AdvancedFilterKey, values: string[] = []) {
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
    const next = feed.results[pageIndex + amount];
    if (next) selectItem(next.item, false);
  }

  /** E: mark the item reviewed and open the next one still to review, for an inbox-zero pass. Again on a reviewed item unmarks it. */
  function reviewAndNext() {
    if (!selected) return;
    const { item } = selected;
    void mark([item.id], !item.reviewed);
    if (item.reviewed) return;
    const unreviewed = ({ item: row }: { item: Action }) => !row.reviewed && row.id !== item.id;
    const next = feed.results.slice(pageIndex + 1).find(unreviewed) ?? feed.results.slice(0, Math.max(pageIndex, 0)).find(unreviewed);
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
    const rows = selection.length ? feed.results.filter(({ item }) => selection.includes(item.id)) : group;
    const ids = rows.filter(({ item }) => !item.reviewed).map(({ item }) => item.id);
    if (!ids.length) { toast(selection.length ? 'The selected items are already reviewed.' : 'Everything in this group is already reviewed.'); return; }
    void mark(ids, true);
    clearSelection();
  }

  function openSelected() {
    if (!selected) return;
    selectItem(selected.item);
    document.querySelector<HTMLElement>('.reviewFooter button')?.focus();
  }

  const unreviewed = feed.results.filter(({ item }) => !item.reviewed).map(({ item }) => item.id);
  const markVisibleReviewed = () => void mark(unreviewed, true);
  const exhausted = feed.status === 'Exhausted';
  const isPicked = Boolean(selected && selection.includes(selected.item.id));
  useCommands('inbox', [
    { id: 'inbox.open', group: 'Inbox', label: 'Open the item', keys: 'enter', hidden: true, run: openSelected },
    ...selected ? [
      { id: 'inbox.select', group: 'Inbox', label: isPicked ? 'Deselect this item' : 'Select this item', icon: 'select', keys: 'x',
        run: () => toggleSelect(selected.item) },
      { id: 'inbox.reviewMany', group: 'Inbox', icon: 'checks', keys: 'shift+e', keywords: ['bulk', 'group'],
        label: selection.length ? `Mark ${selection.length} selected reviewed` : `Mark all from ${groupTitle === 'Today' ? 'today' : groupTitle} reviewed`,
        run: reviewMany },
    ] satisfies Command[] : [],
    ...selection.length ? [{ id: 'inbox.clearSelection', group: 'Inbox', label: 'Clear the selection', icon: 'x', keys: 'escape', run: clearSelection } satisfies Command] : [],
    ...unreviewed.length ? [{ id: 'inbox.reviewLoaded', group: 'Inbox', label: exhausted ? 'Mark all reviewed' : 'Mark loaded reviewed', icon: 'checks',
      run: markVisibleReviewed } satisfies Command] : [],
    ...filtered ? [{ id: 'inbox.clearFilters', group: 'Inbox', label: 'Clear filters', icon: 'filters', run: () => changeFilters() } satisfies Command] : [],
  ]);

  return {
    feed, filterKey, apps, sessions, advanced, date, filtered, changeFilters, changeDate, clearAdvancedFilters, selected, pageIndex, loadingSelection, selectItem, openItem, move,
    reviewAndNext, selection, toggleSelect, clearSelection, reviewMany, showItem: showDetail, showShortcuts: () => showOverlay('shortcuts'),
    hasUnreviewed: unreviewed.length > 0, markVisibleReviewed,
  };
}
