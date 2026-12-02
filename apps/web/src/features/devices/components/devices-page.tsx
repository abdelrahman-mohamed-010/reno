import { Link } from 'react-router';
import { Chip, Confirm, Hint, PageHeader, SettingRow, SettingsGroup } from '@reno/ui';
import { agentNames, collectorOutdated, collectorVersion, type Machine } from '@reno/core';
import { readableError } from '@/lib/feedback';
import { workspaceHref } from '@/lib/routing';
import { fullWhenOf, whenOf } from '@/lib/format';
import type { WorkspacePageProps } from '@/lib/workspace';
import { LinkedFolders } from './linked-folders';
import { useDeviceRevocation } from '../hooks/use-device-revocation';

/** A device that sent something in the last 15 minutes is working now. A quiet device isn't a problem: no one may be coding. */
const activeWindowMs = 15 * 60_000;

function lastSeen(machine: Machine) {
  const lastAt = Math.max(machine.lastSeenAt ?? 0, machine.collector?.at ?? 0) || undefined;
  return { lastAt, active: Boolean(!machine.revokedAt && lastAt && Date.now() - lastAt < activeWindowMs) };
}

export function DevicesSettings({ snapshot, workspaceId, workspaceName, toast }: WorkspacePageProps) {
  const revoke = useDeviceRevocation(toast);
  return <>
    <PageHeader title="Devices" description={`Manage linked devices and the folders Reno captures for ${workspaceName}.`}/>
    <div className="settingsBlocks">
      <LinkedFolders folders={snapshot.folders} machines={snapshot.machines} workspaceId={workspaceId} toast={toast} onError={(error) => toast(readableError(error))}/>
      <SettingsGroup title="Linked devices" description="Device links are shared across your workspaces.">
        {snapshot.machines.length === 0 && <p className="settingsDescription">No devices linked. <Link className="textLink" to={workspaceHref('/onboarding', workspaceId)}>Link agents</Link></p>}
        {snapshot.machines.map((machine) => {
          const { lastAt, active } = lastSeen(machine);
          const version = machine.collector?.version;
          const outdated = !machine.revokedAt && Boolean(lastAt) && collectorOutdated(version);
          const agents = machine.collector?.agents?.map((agent) => agentNames[agent]).join(', ');
          // One status line: when it was last heard from, its collector, and the agents it watches.
          const description = lastAt
            ? <>
              <Hint label={fullWhenOf(lastAt)}><span>{active ? 'Active now' : `Last seen ${whenOf(lastAt)}`}</span></Hint>
              {version && <> · Collector {version}</>}
              {outdated && <> · <Hint label={`Run the setup command from Link agents on this device again to get ${collectorVersion}.`}><span className="text-warn">update available</span></Hint></>}
              {agents && <> · {agents}</>}
            </>
            : 'Waiting for its first event';
          return <SettingRow key={machine.id}
            label={<span className="inline-flex items-center gap-(--space-3)">
              {active && <span className="deviceActiveDot" role="img" aria-label="Active now"/>}
              <span>{machine.label}</span>
            </span>}
            description={description}>
            {machine.revokedAt
              ? <Chip tone="mute">Revoked</Chip>
              : <Confirm label="Revoke device" description={`${machine.label} will stop sending events until you link it again.`} onConfirm={() => revoke(machine.id)}>Revoke</Confirm>}
          </SettingRow>;
        })}
      </SettingsGroup>
    </div>
  </>;
}
