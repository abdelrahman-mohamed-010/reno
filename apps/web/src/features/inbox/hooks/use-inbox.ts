import { useState, type MouseEvent } from 'react';
import { usePaginatedQuery, useQuery } from 'convex/react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { needsAttention, type Action } from '@reno/core';
import { useShell } from '@/features/app-shell';
import { api } from '@/lib/convex';
import { withQuery, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import { useSearchTerm } from '@/hooks/use-search-term';
import { advancedFilterKeys, dateFilterKeys, dateRange, feedPageSize, isApp, matchesAdvancedFilters, readAdvancedFilters, readDateFilter,
  type AdvancedFilterKey, type DateFilterValue } from '../lib/filters';
import { useReviewActions } from './use-review-actions';
import { useInboxShortcuts } from './use-inbox-shortcuts';

export function useInbox(attention: boolean) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { showDetail, closeDetail } = useShell();
  const { workspaceId } = useWorkspace();
  const [query, setQuery] = useSearchParams();
  const [noteRequest, setNoteRequest] = useState(0);
  const mark = useReviewActions();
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

  function markSelected() {
    if (!selected) return;
    void mark([selected.item.id], !selected.item.reviewed);
    if (attention && feed.results.length <= 1) closeDetail();
  }

  function openSelected() {
    if (!selected) return;
    selectItem(selected.item);
    document.querySelector<HTMLElement>('.reviewFooter button')?.focus();
  }

  /** N: the note on the item shown, opened in its pane. */
  function noteSelected() {
    if (!selected) return;
    selectItem(selected.item);
    setNoteRequest((request) => request + 1);
  }

  useInboxShortcuts({ move, review: markSelected, open: openSelected, note: noteSelected });

  const unreviewed = feed.results.filter(({ item }) => !item.reviewed).map(({ item }) => item.id);
  return {
    feed, filterKey, apps, sessions, advanced, date, filtered, changeFilters, changeDate, clearAdvancedFilters, selected, pageIndex, loadingSelection, selectItem, openItem, noteRequest, move, markSelected,
    hasUnreviewed: unreviewed.length > 0, markVisibleReviewed: () => void mark(unreviewed, true),
  };
}
