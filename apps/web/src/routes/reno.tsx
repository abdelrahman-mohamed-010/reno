import { Link, Navigate, useLocation } from 'react-router';
import { Button, Empty } from '@reno/ui';
import { AuthPage, useWorkspaceAccess, type AuthMode } from '@/features/auth';
import { useAppearance, useNotice, WorkspaceLoading, WorkspaceShell } from '@/features/app-shell';
import { returnPath, routes, workspaceHref } from '@/lib/routing';
import { WorkspaceRoutes } from './workspace-routes';

const authPages: Record<string, AuthMode | undefined> = {
  '/sign-in': 'sign-in', '/sign-up': 'sign-up', '/forgot-password': 'forgot-password',
};

export function Reno() {
  const location = useLocation();
  const requestedWorkspace = new URLSearchParams(location.search).get('workspace') ?? 'personal';
  const { config, isLoading, isAuthenticated, workspaces, active, workspaceId, snapshot } = useWorkspaceAccess(requestedWorkspace);

  const { theme, toggleTheme } = useAppearance();
  const { notice, toast, dismiss, hold, release } = useNotice();
  const authPage = authPages[location.pathname];
  const home = location.pathname === '/' || /^\/demo(?:\/|$)/.test(location.pathname);
  const destination = returnPath(location.state);
  let page;
  if (!config || isLoading) page = <WorkspaceLoading/>;
  else if (!isAuthenticated) {
    if (!authPage || authPage === 'forgot-password' && !config.emailCodes) {
      page = <Navigate replace to="/sign-in" state={{ returnTo: home ? undefined : location.pathname + location.search }}/>;
    } else {
      page = <AuthPage key={authPage} mode={authPage} github={config.github} emailCodes={config.emailCodes}
        next={destination ?? '/'} routeState={{ returnTo: destination }}/>;
    }
  } else if (!workspaces) page = <WorkspaceLoading/>;
  else if (!active) page = <main className="launch"><Empty icon="inbox" title="Workspace unavailable"
    action={<Button asChild><Link to={routes.inbox}>Open {workspaces[0]?.name ?? 'Personal'}</Link></Button>}>Choose a workspace you own.</Empty></main>;
  else if (!snapshot) page = <WorkspaceLoading/>;
  else if (home || authPage) {
    const connected = snapshot.machines.some((machine) => !machine.revokedAt);
    const start = snapshot.preferences.startPage === 'all' ? routes.all : routes.inbox;
    page = <Navigate replace to={destination ?? workspaceHref(connected ? start : routes.onboarding, workspaceId)}/>;
  } else {
    const scope = { snapshot, workspaceId, workspace: active, workspaceName: active.name, toast, siteUrl: config.siteUrl };
    page = <WorkspaceRoutes shell={<WorkspaceShell key={active.id} scope={scope} workspaces={workspaces} theme={theme} toggleTheme={toggleTheme}/>}/>;
  }
  return <>{page}<div role="status" aria-live="polite" className={`snackbar ${notice ? 'show' : ''}`}
    onMouseEnter={hold} onMouseLeave={release} onFocus={hold} onBlur={release}>
    {notice?.text}
    {notice?.action && <Button size="sm" variant="ghost" className="snackbarAction" onClick={() => { notice.action?.run(); dismiss(); }}>{notice.action.label}</Button>}
  </div></>;
}
