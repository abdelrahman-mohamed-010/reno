import { Outlet } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { Button } from '@reno/ui';
import type { WorkspaceOption } from '@reno/core';
import { WorkspaceContext, type WorkspacePageProps } from '@/lib/workspace';
import { ShellContext } from '../context';
import { useWorkspaceShell } from '../hooks/use-workspace-shell';
import { Sidebar } from './sidebar';

export function WorkspaceShell({ scope, workspaces, theme, toggleTheme }: {
  scope: WorkspacePageProps & { workspace: WorkspaceOption; siteUrl: string };
  workspaces: WorkspaceOption[]; theme: string; toggleTheme: () => void;
}) {
  const { queryClient, inbox, detailOnMobile, navOpen, searchRef, inSettings, sidebarHidden, search, changeSearch,
    closeNavigation, onNavigate, pickWorkspace, createWorkspace, shell } = useWorkspaceShell(scope.workspaceId);
  return <QueryClientProvider client={queryClient}><WorkspaceContext value={scope}>
    <ShellContext value={shell}>
      <div className={`workspace ${detailOnMobile ? 'showDetail' : ''} ${sidebarHidden ? 'sidebarHidden' : ''}`}>
        <Sidebar open={navOpen} onClose={closeNavigation} onNavigate={onNavigate} onPickWorkspace={pickWorkspace} onCreate={createWorkspace}
          workspaces={workspaces} search={search} searchRef={searchRef} onSearch={changeSearch} inSettings={inSettings} dark={theme === 'dark'} toggleTheme={toggleTheme}/>
        {navOpen && <Button className="navShade" onClick={closeNavigation} aria-label="Close navigation"/>}
        <main className={inbox ? 'frame inboxFrame' : 'frame pageFrame'}><Outlet/></main>
      </div>
    </ShellContext>
  </WorkspaceContext></QueryClientProvider>;
}
