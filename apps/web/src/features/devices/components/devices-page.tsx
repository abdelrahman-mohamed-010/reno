import { Link } from 'react-router';
import { Chip, Confirm, PageHeader, SettingRow, SettingsGroup } from '@reno/ui';
import { readableError } from '@/lib/feedback';
import { workspaceHref } from '@/lib/routing';
import { dateOf, timeOf } from '@/lib/format';
import type { WorkspacePageProps } from '@/lib/workspace';
import { LinkedFolders } from './linked-folders';
import { useDeviceRevocation } from '../hooks/use-device-revocation';

export function DevicesSettings({ snapshot, workspaceId, workspaceName, toast }: WorkspacePageProps) {
  const revoke = useDeviceRevocation(toast);
  return <>
    <PageHeader title="Devices" description={`Manage linked devices and the folders Reno captures for ${workspaceName}.`}/>
    <div className="settingsBlocks">
      <LinkedFolders folders={snapshot.folders} machines={snapshot.machines} workspaceId={workspaceId} toast={toast} onError={(error) => toast(readableError(error))}/>
      <SettingsGroup title="Linked machines" description="Machine links are shared across your workspaces.">
        {snapshot.machines.length === 0 && <p className="settingsDescription">No machines linked. <Link className="textLink" to={workspaceHref('/onboarding', workspaceId)}>Link Claude Code</Link></p>}
        {snapshot.machines.map((machine) => <SettingRow key={machine.id} label={machine.label}
          description={machine.lastSeenAt ? `Last event ${dateOf(machine.lastSeenAt)} at ${timeOf(machine.lastSeenAt)}` : 'Waiting for first event'}>
          {machine.revokedAt ? <Chip tone="mute">Revoked</Chip> : <Confirm label="Revoke machine" description={`${machine.label} will stop sending events until you link it again.`} onConfirm={() => revoke(machine.id)}>Revoke</Confirm>}</SettingRow>)}
      </SettingsGroup>
    </div>
  </>;
}
