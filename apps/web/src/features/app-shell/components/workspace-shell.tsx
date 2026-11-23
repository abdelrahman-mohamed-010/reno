import { Outlet } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { Button, CommandMenu, ShortcutSheet } from '@reno/ui';
import type { WorkspaceOption } from '@reno/core';
import { WorkspaceContext, type WorkspacePageProps } from '@/lib/workspace';
import { ShellContext } from '../context';
import { useAppCommands } from '../hooks/use-app-commands';
import { useCommandMenu } from '../hooks/use-command-menu';
import { useAttentionAlerts } from '../hooks/use-attention-alerts';
import { useWorkspaceShell } from '../hooks/use-workspace-shell';
import { Sidebar } from './sidebar';

export function WorkspaceShell({ scope, workspaces, theme, toggleTheme }: {
  scope: WorkspacePageProps & { workspace: WorkspaceOption; siteUrl: string };
  workspaces: WorkspaceOption[]; theme: string; toggleTheme: () => void;
}) {
  const { queryClient, inbox, detailOnMobile, navOpen, inSettings, sidebarHidden, compact, toggleSidebar,
    closeNavigation, onNavigate, pickWorkspace, createWorkspace, shell } = useWorkspaceShell();
  useAppCommands({ workspaceId: scope.workspaceId, current: scope.workspace.id, workspaces, dark: theme === 'dark', toggleTheme, sidebarHidden: compact ? undefined : sidebarHidden,
    toggleSidebar, pickWorkspace });
  const { menu, sheet } = useCommandMenu(scope.workspaceId);
  useAttentionAlerts(scope.workspaceId);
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
    </ShellContext>
  </WorkspaceContext></QueryClientProvider>;
}
