import { useEffect, useState } from 'react';
import { useQuery } from 'convex/react';
import { useNavigate } from 'react-router';
import Fuse from 'fuse.js';
import type { MenuEntry, MenuSection } from '@reno/ui';
import { claimAlarm, claimStateLabels, displayTitle, failureStands, glyph, needsAttention, serviceOf, sessionLabel, type Action } from '@reno/core';
import { useCompactLayout } from '@/hooks/use-compact-layout';
import { useSearchTerm } from '@/hooks/use-search-term';
import { runCommand, useCommandOverlay, useCommandSections, type Command } from '@/lib/commands';
import { api, type Id } from '@/lib/convex';
import { whenOf } from '@/lib/format';
import { readRecent } from '@/lib/recent-items';
import { routes, sessionUrl, withQuery, workspaceHref } from '@/lib/routing';

const problem = (item: Action): MenuEntry['badge'] => failureStands(item) ? { label: 'Failed', tone: 'bad' }
  : claimAlarm(item.claimState) ? { label: claimStateLabels[item.claimState!], tone: 'bad' }
    : needsAttention(item) ? { label: 'Needs attention', tone: 'warn' } : undefined;

const commandEntry = (command: Command, marks?: MenuEntry['marks']): MenuEntry => ({
  id: `command:${command.id}`, label: command.label, icon: command.icon, logo: command.logo, keys: command.keys, marks,
});

/**
 * The menu behind Ctrl+K, / and the sidebar's search: Recent and every command while empty; as you type, matching
 * actions and sessions from your activity next to commands ranked with typos forgiven. A command that matches almost
 * exactly comes first; otherwise your activity does. A leading > lists commands only.
 */
export function useCommandMenu(workspaceId?: Id<'workspaces'>) {
  const navigate = useNavigate();
  const compact = useCompactLayout();
  const { open, show, returnFocus } = useCommandOverlay();
  const menuOpen = open === 'menu';
  const [search, setSearch] = useState('');
  const [value, setValue] = useState('');
  const commandsOnly = search.trimStart().startsWith('>');
  const term = search.trim().replace(/^>\s*/, '').slice(0, 120);
  const typed = useSearchTerm(commandsOnly ? '' : term);
  const results = useQuery(api.inbox.items.quickSearch, menuOpen && typed.length >= 2 ? { workspaceId, term: typed } : 'skip');
  const grouped = useCommandSections(menuOpen, (command) => !command.hidden);
  const shortcuts = useCommandSections(open === 'shortcuts');

  // Built only while the menu is open, so a closed one costs the page nothing.
  let sections: MenuSection[] = [];
  if (menuOpen && !term) {
    const recent = commandsOnly ? [] : readRecent(workspaceId).map((item): MenuEntry => ({
      id: `item:${item.id}`, label: item.title, logo: item.service, meta: whenOf(item.at),
    }));
    sections = [{ heading: 'Recent', entries: recent }, ...grouped.map(({ heading, commands }) => ({ heading, entries: commands.map((command) => commandEntry(command)) }))];
  } else if (menuOpen) {
    const fuse = new Fuse(grouped.flatMap(({ commands }) => commands), {
      keys: [{ name: 'label', weight: 3 }, { name: 'keywords', weight: 1 }, { name: 'group', weight: 0.5 }],
      // Typos are forgiven in longer words; short ones must match closely, or "dark" would also find "Mark".
      includeMatches: true, includeScore: true, ignoreLocation: true, threshold: term.length < 5 ? 0.15 : 0.38,
    });
    const ranked = fuse.search(term).slice(0, commandsOnly ? 20 : 6);
    const commands = { heading: 'Commands', entries: ranked.map(({ item, matches }) => commandEntry(item, matches?.find(({ key }) => key === 'label')?.indices)) };
    const actions = { heading: 'Actions', entries: (results?.actions ?? []).map((item): MenuEntry => ({
      id: `item:${item.id}`, label: displayTitle(item), logo: serviceOf(item), detail: item.snippet ?? (item.destination || undefined),
      meta: whenOf(item.at), badge: problem(item),
    })) };
    const sessions = { heading: 'Sessions', entries: (results?.sessions ?? []).map((session): MenuEntry => ({
      id: `session:${session.id}`, label: sessionLabel(session), initial: glyph(session), detail: session.repo ?? session.folder, meta: whenOf(session.startedAt),
    })) };
    const everything = { heading: 'Search', entries: [{ id: 'search', label: `Search all activity for “${term}”`, icon: 'search',
      detail: results?.more ? 'More matches than fit here' : undefined } satisfies MenuEntry] };
    const exact = (ranked[0]?.score ?? 1) < 0.08;
    sections = commandsOnly ? [commands] : exact ? [commands, actions, sessions, everything] : [actions, sessions, commands, everything];
  }

  // The highlight starts on the first line, and goes back there whenever the list changes under it.
  const listed = sections.flatMap(({ entries }) => entries.map(({ id }) => id)).join('\n');
  useEffect(() => { setValue(listed.split('\n')[0]); }, [listed]);
  // However it closed (Esc, a click outside, Ctrl+K again), it opens next time empty.
  useEffect(() => { if (!menuOpen) setSearch(''); }, [menuOpen]);

  const close = () => show(undefined);
  return {
    menu: {
      open: menuOpen, onCloseAutoFocus: returnFocus, search, onSearch: setSearch, value, onValueChange: setValue, sections, commandsOnly,
      searching: !commandsOnly && term.length >= 2 && (typed !== term || results === undefined),
      onOpenChange: (next: boolean) => next ? show('menu') : close(),
      onRun(id: string) {
        close();
        const [kind] = id.split(':', 1);
        const key = id.slice(kind.length + 1);
        if (kind === 'command') window.setTimeout(() => runCommand(key));
        // On a phone the item opens on its own page; on wider screens in All actions, beside the list.
        else if (kind === 'item') void navigate(workspaceHref(compact ? `/actions/${encodeURIComponent(key)}` : withQuery(routes.all, new URLSearchParams({ item: key })), workspaceId));
        else if (kind === 'session') void navigate(workspaceHref(sessionUrl(key), workspaceId));
        else void navigate(workspaceHref(withQuery(routes.all, new URLSearchParams({ q: term })), workspaceId));
      },
    },
    sheet: { open: open === 'shortcuts', onCloseAutoFocus: returnFocus, sections: shortcuts, onOpenChange: (next: boolean) => show(next ? 'shortcuts' : undefined) },
  };
}
