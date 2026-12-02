import { Outlet } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { Button, CommandMenu, ShortcutSheet } from '@reno/ui';
import type { WorkspaceOption } from '@reno/core';
import { allowSingleKeys } from '@/lib/commands';
import { applyFormats } from '@/lib/format';
import { WorkspaceContext, type WorkspacePageProps } from '@/lib/workspace';
import { ShellContext } from '../context';
import { useAppCommands } from '../hooks/use-app-commands';
import { AccountPanel } from './account-panel';
import { useCommandMenu } from '../hooks/use-command-menu';
import { useAttentionAlerts } from '../hooks/use-attention-alerts';
import { useTabBadge } from '../hooks/use-tab-badge';
import { useWorkspaceShell } from '../hooks/use-workspace-shell';
import { Sidebar } from './sidebar';

export function WorkspaceShell({ scope, workspaces, theme, toggleTheme }: {
  scope: WorkspacePageProps & { workspace: WorkspaceOption; siteUrl: string };
  workspaces: WorkspaceOption[]; theme: string; toggleTheme: () => void;
}) {
  // Before anything below renders, so every date, time and shortcut follows the person's preferences.
  applyFormats(scope.snapshot.preferences);
  allowSingleKeys(scope.snapshot.preferences.shortcuts);
  const { queryClient, inbox, detailOnMobile, navOpen, inSettings, sidebarHidden, compact, toggleSidebar,
    closeNavigation, onNavigate, pickWorkspace, createWorkspace, shell } = useWorkspaceShell();
  useAppCommands({ workspaceId: scope.workspaceId, current: scope.workspace.id, workspaces, views: scope.snapshot.views, dark: theme === 'dark', toggleTheme, sidebarHidden: compact ? undefined : sidebarHidden,
    toggleSidebar, pickWorkspace });
  const { menu, sheet } = useCommandMenu(scope.workspaceId);
  useAttentionAlerts(scope.workspaceId);
  useTabBadge({ unread: scope.snapshot.unread, workspaceName: scope.workspace.name, multiWorkspace: workspaces.length > 1 });
  return <QueryClientProvider client={queryClient}><WorkspaceContext value={scope}>
    <ShellContext value={shell}>
      <div className={`workspace ${detailOnMobile ? 'showDetail' : ''} ${sidebarHidden ? 'sidebarHidden' : ''}`}>
        <Sidebar open={navOpen} onClose={closeNavigation} onNavigate={onNavigate} onPickWorkspace={pickWorkspace} onCreate={createWorkspace}
          workspaces={workspaces} onSearch={() => { closeNavigation(); menu.onOpenChange(true); }} inSettings={inSettings} dark={theme === 'dark'} toggleTheme={toggleTheme}/>
        {navOpen && <Button className="navShade" onClick={closeNavigation} aria-label="Close navigation"/>}
        <main className={inbox ? 'frame inboxFrame' : 'frame pageFrame'}><Outlet/></main>
      </div>
      <CommandMenu {...menu}/>
      <ShortcutSheet {...sheet}/>
      <AccountPanel/>
    </ShellContext>
  </WorkspaceContext></QueryClientProvider>;
}
