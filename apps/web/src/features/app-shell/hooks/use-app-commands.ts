import { useNavigate } from 'react-router';
import type { IconName } from '@reno/ui';
import type { SavedView, WorkspaceOption } from '@reno/core';
import { useCommands, useCommandOverlay, type Command } from '@/lib/commands';
import { useAccountPanel } from './use-account-settings';
import { routes, settingsRoutes, workflowRoutes, workspaceHref } from '@/lib/routing';
import { viewGlyph, viewHref } from '@/lib/views';

/** Commands that work on every page: going places, switching workspace, the theme, search and the overlays themselves. */
export function useAppCommands({ workspaceId, current, workspaces, views, dark, toggleTheme, sidebarHidden, toggleSidebar, pickWorkspace }: {
  workspaceId?: string; current: string; workspaces: WorkspaceOption[]; views: SavedView[]; dark: boolean; toggleTheme: () => void;
  /** Undefined on narrow screens, where the sidebar is a drawer. */
  sidebarHidden?: boolean; toggleSidebar: () => void; pickWorkspace: (id: string) => void;
}) {
  const navigate = useNavigate();
  const { open, show } = useCommandOverlay();
  const showAccount = useAccountPanel((state) => state.show);
  const go = (id: string, label: string, path: string, icon: IconName, keys?: string, keywords?: string[]): Command => ({
    id: `go.${id}`, group: 'Go to', label, icon, keys, keywords, run: () => void navigate(workspaceHref(path, workspaceId)),
  });

  useCommands('app', [
    go('attention', 'Needs attention', routes.inbox, 'attention', 'g>i', ['inbox', 'review']),
    go('all', 'All actions', routes.all, 'layers', 'g>a', ['activity', 'feed']),
    go('workflows', 'Workflows', routes.workflows, 'workflow', 'g>w', ['automation']),
    go('runs', 'Runs', workflowRoutes.allRuns, 'history', 'g>r', ['workflow runs', 'history']),
    go('templates', 'Templates', workflowRoutes.templates, 'templates', 'g>t'),
    go('settings', 'Workspace profile', settingsRoutes.profile, 'settings', 'g>s', ['workspace settings', 'name', 'logo']),
    go('devices', 'Devices', settingsRoutes.devices, 'laptop', undefined, ['machines', 'folders']),
    go('integrations', 'Integrations', settingsRoutes.integrations, 'plug', undefined, ['github', 'slack', 'linear', 'sentry', 'vercel', 'connect']),
    go('rules', 'Capture and claims', settingsRoutes.rules, 'captureRules', undefined, ['capture rules', 'claim checks']),
    go('automation', 'Automation settings', workflowRoutes.settings, 'zap', undefined, ['quiet hours', 'pause workflows']),
    go('agents', 'Link agents', routes.onboarding, 'link', undefined, ['claude code', 'cursor', 'codex', 'collector']),
    go('docs', 'Docs', routes.docs, 'book', undefined, ['help']),
    ...views.map((view): Command => ({
      id: `view.${view.id}`, group: 'Go to', label: view.name, logo: viewGlyph(view).logo, icon: viewGlyph(view).icon, keywords: ['view', 'saved'],
      run: () => void navigate(viewHref(view, workspaceId)),
    })),
    ...workspaces.filter(({ id }) => id !== current).map((workspace): Command => ({
      id: `workspace.${workspace.id}`, group: 'Workspaces', label: `Switch to ${workspace.name}`, icon: 'workspace', run: () => pickWorkspace(workspace.id),
    })),
    // / and Ctrl+K both open the menu; Ctrl+K works while typing too.
    { id: 'app.search', group: 'App', label: 'Search', icon: 'search', keys: 'slash', hidden: true, run: () => show('menu') },
    { id: 'app.menu', group: 'App', label: 'Search and commands', icon: 'command', keys: 'mod+k', anywhere: true, hidden: true,
      run: () => show(open === 'menu' ? undefined : 'menu') },
    { id: 'app.account', group: 'App', label: 'Account settings', icon: 'user', keywords: ['profile', 'name', 'email', 'delete my data'],
      run: () => showAccount('profile') },
    { id: 'app.preferences', group: 'App', label: 'Your preferences', icon: 'filters', keys: 'g>p',
      keywords: ['time format', '12-hour', '24-hour', 'date format', 'week', 'theme', 'start page', 'shortcuts'], run: () => showAccount('preferences') },
    { id: 'app.notifications', group: 'App', label: 'Notification settings', icon: 'bell', keywords: ['browser notifications', 'alerts'],
      run: () => showAccount('notifications') },
    { id: 'app.shortcuts', group: 'App', label: 'Keyboard shortcuts', icon: 'keyboard', keys: 'shift+slash', run: () => show('shortcuts') },
    { id: 'app.theme', group: 'App', label: dark ? 'Switch to light mode' : 'Switch to dark mode', icon: dark ? 'sun' : 'moon', keywords: ['theme'], run: toggleTheme },
    ...sidebarHidden === undefined ? [] : [{ id: 'app.sidebar', group: 'App', label: sidebarHidden ? 'Show the sidebar' : 'Hide the sidebar',
      icon: sidebarHidden ? 'minimize' : 'maximize', keywords: ['focus', 'expand'], run: toggleSidebar } satisfies Command],
  ]);
}

