import { Suspense, type ReactElement } from 'react';
import { Link, Navigate, Outlet, Route, Routes, useParams } from 'react-router';
import { Button, Empty } from '@reno/ui';
import { WorkspaceLoading, WorkspacePage } from '@/features/app-shell';
import { DevicesSettings, Onboarding } from '@/features/devices';
import { DocsPage } from '@/features/docs';
import { ActionPage, InboxPage } from '@/features/inbox';
import { GithubCallbackPage, GithubSetupPage, Integrations } from '@/features/integrations';
import { RulesPage } from '@/features/settings';
import { RunsPage, TemplatesPage, WorkflowPage, WorkflowSettingsPage, WorkflowsPage } from '@/features/workflows';
import { WorkspaceProfile } from '@/features/workspaces';
import { routes, sessionUrl, settingsRoutes, workflowRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';

function SettingsPageOutlet() {
  return <WorkspacePage><Outlet/></WorkspacePage>;
}

function SetupRoute() {
  return <Onboarding {...useWorkspace()}/>;
}

function ProfileRoute() {
  const { workspace, workspaceId, toast } = useWorkspace();
  return <WorkspaceProfile key={workspace.name + ':' + (workspace.logo ?? '')} workspace={workspace} workspaceId={workspaceId} toast={toast}/>;
}

function DevicesRoute() {
  return <DevicesSettings {...useWorkspace()}/>;
}

function RulesRoute() {
  return <RulesPage {...useWorkspace()}/>;
}

function IntegrationsRoute() {
  return <Integrations {...useWorkspace()}/>;
}


function WorkflowRoute() {
  return <Suspense fallback={<WorkspaceLoading/>}><WorkflowPage/></Suspense>;
}

function WorkspaceRedirect({ to }: { to: string }) {
  const { workspaceId } = useWorkspace();
  return <Navigate replace to={workspaceHref(to, workspaceId)}/>;
}

function SessionRedirect() {
  const { sessionId } = useParams();
  return <WorkspaceRedirect to={sessionId ? sessionUrl(sessionId) : routes.all}/>;
}

function UnavailableRoute() {
  const { workspaceId } = useWorkspace();
  return <Empty icon="inbox" title="Page unavailable" action={<Button asChild><Link to={workspaceHref(routes.inbox, workspaceId)}>Back to inbox</Link></Button>}>
    This page or action couldn’t be found.
  </Empty>;
}

export function WorkspaceRoutes({ shell }: { shell: ReactElement }) {
  return <Routes>
    <Route element={shell}>
      <Route path={routes.inbox} element={<InboxPage attention/>}/>
      <Route path={routes.all} element={<InboxPage attention={false}/>}/>
      <Route path="/actions/:actionId" element={<ActionPage/>}/>
      <Route path={`${routes.docs}/:topic?`} element={<DocsPage/>}/>
      <Route path="/sessions" element={<WorkspaceRedirect to={routes.all}/>}/>
      <Route path="/sessions/:sessionId" element={<SessionRedirect/>}/>
      <Route path="/rules" element={<WorkspaceRedirect to={settingsRoutes.rules}/>}/>
      <Route path="/integrations/github/setup" element={<GithubSetupPage/>}/>
      <Route path="/integrations/github/callback" element={<GithubCallbackPage/>}/>
      <Route path="/integrations" element={<WorkspaceRedirect to={settingsRoutes.integrations}/>}/>
      <Route path="/workflows/:workflowId" element={<WorkflowRoute/>}/>
      <Route path="/workflows/:workflowId/runs" element={<WorkflowRoute/>}/>
      <Route path="/workflows/:workflowId/runs/:runId" element={<WorkflowRoute/>}/>
      {/* Notification settings became workflows. */}
      <Route path="/settings/notifications" element={<WorkspaceRedirect to={workflowRoutes.settings}/>}/>
      <Route path="/settings/account" element={<WorkspaceRedirect to={settingsRoutes.profile}/>}/>
      <Route element={<SettingsPageOutlet/>}>
        <Route path={routes.onboarding} element={<SetupRoute/>}/>
        <Route path={settingsRoutes.profile} element={<ProfileRoute/>}/>
        <Route path={settingsRoutes.devices} element={<DevicesRoute/>}/>
        <Route path={settingsRoutes.rules} element={<RulesRoute/>}/>
        <Route path={settingsRoutes.integrations} element={<IntegrationsRoute/>}/>
        <Route path={routes.workflows} element={<WorkflowsPage/>}/>
        <Route path={workflowRoutes.templates} element={<TemplatesPage/>}/>
        <Route path={workflowRoutes.allRuns} element={<RunsPage/>}/>
        <Route path={workflowRoutes.settings} element={<WorkflowSettingsPage/>}/>
        <Route path="*" element={<UnavailableRoute/>}/>
      </Route>
    </Route>
  </Routes>;
}
