import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { IconName } from '@reno/ui';
import type { WorkspaceOption } from '@reno/core';
import { runCommand, useCommands, useCommandOverlay, useCommandSections, type Command } from '@/lib/commands';
import { routes, settingsRoutes, withQuery, workflowRoutes, workspaceHref } from '@/lib/routing';

/** Commands that work on every page: going places, switching workspace, the theme, search and the overlays themselves. */
export function useAppCommands({ workspaceId, current, workspaces, dark, toggleTheme, sidebarHidden, toggleSidebar, focusSearch, pickWorkspace }: {
  workspaceId?: string; current: string; workspaces: WorkspaceOption[]; dark: boolean; toggleTheme: () => void;
  /** Undefined on narrow screens, where the sidebar is a drawer. */
  sidebarHidden?: boolean; toggleSidebar: () => void; focusSearch: () => void; pickWorkspace: (id: string) => void;
}) {
  const navigate = useNavigate();
  const { open, show } = useCommandOverlay();
  const go = (id: string, label: string, path: string, icon: IconName, keys?: string, keywords?: string[]): Command => ({
    id: `go.${id}`, group: 'Go to', label, icon, keys, keywords, run: () => void navigate(workspaceHref(path, workspaceId)),
  });

  useCommands('app', [
    go('attention', 'Needs attention', routes.inbox, 'attention', 'g>i', ['inbox', 'review']),
    go('all', 'All actions', routes.all, 'layers', 'g>a', ['activity', 'feed']),
    go('workflows', 'Workflows', routes.workflows, 'workflow', 'g>w', ['automation']),
    go('runs', 'Runs', workflowRoutes.allRuns, 'history', 'g>r', ['workflow runs', 'history']),
    go('templates', 'Templates', workflowRoutes.templates, 'templates', 'g>t'),
    go('settings', 'Settings', settingsRoutes.profile, 'settings', 'g>s', ['workspace profile', 'name', 'logo']),
    go('devices', 'Devices', settingsRoutes.devices, 'laptop', undefined, ['machines', 'folders']),
    go('integrations', 'Integrations', settingsRoutes.integrations, 'plug', undefined, ['github', 'slack', 'linear', 'sentry', 'vercel', 'connect']),
    go('rules', 'Capture rules', settingsRoutes.rules, 'captureRules'),
    go('automation', 'Automation settings', workflowRoutes.settings, 'zap', undefined, ['notifications', 'quiet hours']),
    go('agents', 'Link agents', routes.onboarding, 'link', undefined, ['claude code', 'cursor', 'collector']),
    go('docs', 'Docs', routes.docs, 'book', undefined, ['help']),
    ...workspaces.filter(({ id }) => id !== current).map((workspace): Command => ({
      id: `workspace.${workspace.id}`, group: 'Workspaces', label: `Switch to ${workspace.name}`, icon: 'workspace', run: () => pickWorkspace(workspace.id),
    })),
    { id: 'app.search', group: 'App', label: 'Search activity', icon: 'search', keys: 'slash', run: focusSearch },
    { id: 'app.menu', group: 'App', label: 'Open the command menu', icon: 'command', keys: 'mod+k', anywhere: true, hidden: true,
      run: () => show(open === 'menu' ? undefined : 'menu') },
    { id: 'app.shortcuts', group: 'App', label: 'Keyboard shortcuts', icon: 'keyboard', keys: 'shift+slash', run: () => show('shortcuts') },
    { id: 'app.theme', group: 'App', label: dark ? 'Switch to light mode' : 'Switch to dark mode', icon: dark ? 'sun' : 'moon', keywords: ['theme'], run: toggleTheme },
    ...sidebarHidden === undefined ? [] : [{ id: 'app.sidebar', group: 'App', label: sidebarHidden ? 'Show the sidebar' : 'Hide the sidebar',
      icon: sidebarHidden ? 'minimize' : 'maximize', keywords: ['focus', 'expand'], run: toggleSidebar } satisfies Command],
  ]);
}

/** The command menu and the shortcut sheet: their state, what they list, and running a pick. */
export function useCommandMenu(workspaceId?: string) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { open, show } = useCommandOverlay();
  const [search, setSearch] = useState('');
  const term = search.trim().slice(0, 240);
  const sections = useCommandSections(open === 'menu', (command) => !command.hidden);
  const shortcuts = useCommandSections(open === 'shortcuts');
  const searchSection = { heading: 'Search', commands: term ? [{ id: 'search.activity', label: `Search activity for “${term}”`, icon: 'search' as const, always: true }] : [] };
  const close = () => { show(undefined); setSearch(''); };

  return {
    menu: {
      open: open === 'menu', search, onSearch: setSearch,
      onOpenChange: (next: boolean) => next ? show('menu') : close(),
      sections: sections.map((section) => section.heading === 'Search' ? searchSection : section),
      onRun: (id: string) => {
        close();
        if (id !== 'search.activity') { window.setTimeout(() => runCommand(id)); return; }
        const inbox = pathname === routes.inbox || pathname === routes.all;
        void navigate(workspaceHref(withQuery(inbox ? pathname : routes.all, new URLSearchParams({ q: term })), workspaceId));
      },
    },
    sheet: { open: open === 'shortcuts', sections: shortcuts, onOpenChange: (next: boolean) => show(next ? 'shortcuts' : undefined) },
  };
}
