import { PageHeader } from '@reno/ui';
import type { WorkspacePageProps } from '@/lib/workspace';
import { SlackSettings } from './slack-settings';

export function NotificationSettings({ snapshot, workspaceId, workspaceName, toast }: WorkspacePageProps) {
  const slack = snapshot.integrations.some(({ provider, connected }) => provider === 'slack' && connected);
  return <>
    <PageHeader title="Notifications" description={`Choose what ${workspaceName} sends to Slack.`}/>
    <SlackSettings workspaceId={workspaceId} settings={snapshot.settings} connected={slack} toast={toast}/>
  </>;
}
