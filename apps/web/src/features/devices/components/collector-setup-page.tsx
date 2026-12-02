import { Link } from 'react-router';
import { Button, Callout, Chip, Hint, Icon, Logo, PageHeader, SetupStep, SetupSteps, StatusDot } from '@reno/ui';
import type { Snapshot } from '@reno/core';
import type { Id } from '@/lib/convex';
import { readableError, type Toast } from '@/lib/feedback';
import { settingsRoutes, workspaceHref } from '@/lib/routing';
import { useCollectorSetup } from '../hooks/use-collector-setup';
import { useFolderLinks } from '../hooks/use-folder-links';
import { FolderLinkDialog, folderState } from './linked-folders';

/**
 * Link agents, in the order it happens: set up each device (one command finds Claude Code, Cursor and Codex CLI), link
 * the project folder for this workspace, then see each agent record its first action. Each step says what's done and
 * what's next, and nothing on it needs another page.
 */
export function Onboarding({ snapshot, workspaceId, workspaceName, siteUrl, toast }: {
  snapshot: Snapshot; workspaceId?: Id<'workspaces'>; workspaceName: string; siteUrl: string; toast: Toast;
}) {
  const setup = useCollectorSetup(snapshot, siteUrl, toast);
  const links = useFolderLinks({ folders: snapshot.folders, machines: snapshot.machines, workspaceId, toast, onError: (error) => toast(readableError(error)) });
  const { linked, devices, deviceRows, folders, folderLinked, folderPending, agentRows, recording, command, busy, showSetup } = setup;
  const deviceName = (id: string) => devices.find((device) => device.id === id)?.label ?? 'Device unavailable';
  return <>
    <PageHeader title="Link agents" description={`Capture what your coding agents do in ${workspaceName}.`}
      action={<Button asChild><Link to={workspaceHref('/inbox', workspaceId)}>Open inbox <Icon name="arrow" size={14}/></Link></Button>}/>
    <SetupSteps>
      <SetupStep number={1} complete={linked} title={linked ? `${devices.length} ${devices.length === 1 ? 'device' : 'devices'} linked to your account` : 'Set up your devices'}>
        {linked ? <>
          <ul className="setupRows" aria-label="Linked devices">
            {deviceRows.map(({ id, label, agents, reported, outdated, version }) => <li key={id} className="setupRow">
              <span className="setupRowIcon"><Icon name="laptop" size={16}/></span>
              <span className="setupRowMain">
                <strong>{label}</strong>
                <span>{agents.length ? `Records ${agents.join(', ')}` : reported ? 'No agents found on this device' : 'Run the setup command on it again to see its agents'}</span>
              </span>
              {outdated
                ? <Hint label="Run the setup command on this device to update its collector."><span className="chipHint"><Chip tone="warn">Update available</Chip></span></Hint>
                : <Chip tone="mute">Collector {version}</Chip>}
            </li>)}
          </ul>
          <p>Linked devices are available in all your Reno workspaces.{setup.outdated && ' To update a device, run the setup command on it again; its link stays.'}</p>
          <Button variant="ghost" disabled={busy} aria-expanded={showSetup} aria-controls="collector-setup" className="max-w-full whitespace-normal text-left"
            onClick={setup.toggleSetup}>
            <Icon name={showSetup ? 'up' : 'down'} size={14}/>Add another device or update a collector
          </Button>
        </> : <p>Run the setup command once on each device where your agents work. It sets up every agent it finds there. It needs Node.js 22.18 or newer.</p>}
        <div id="collector-setup" hidden={linked && !showSetup} className={linked ? 'mt-(--space-3)' : ''}>
          {command && <pre className="command">{command}</pre>}
          <div className="stepActions">
            <Button disabled={busy || !siteUrl} onClick={setup.link} variant={linked ? 'default' : 'primary'}><Icon name="copy" size={14}/>{busy ? 'Creating command…' : 'Copy setup command'}</Button>
          </div>
          {command && <p className="stepHint">This code expires in 10 minutes.</p>}
        </div>
      </SetupStep>

      <SetupStep number={2} complete={folderLinked} title={folderLinked ? `Folders linked in ${workspaceName}` : folderPending ? `Confirm a folder in ${workspaceName}` : `Link a folder in ${workspaceName}`}>
        <p>{setup.folderHint}</p>
        {folders.length > 0 && <ul className="setupRows" aria-label="Linked folders">
          {folders.map((folder) => <li key={folder.id} className="setupRow">
            <span className="setupRowIcon"><Icon name="folderOpen" size={16}/></span>
            <span className="setupRowMain"><strong className="wrap-anywhere">{folder.path}</strong><span>{deviceName(folder.machineId)}</span></span>
            <Chip tone={folderState[folder.status].tone}>{folderState[folder.status].label}</Chip>
          </li>)}
        </ul>}
        {linked && <div className="stepActions">
          <Button variant={folderLinked || folderPending ? 'default' : 'primary'} onClick={links.begin}><Icon name="plus" size={14}/>Link a folder</Button>
          {folders.length > 0 && <Button asChild variant="ghost"><Link to={workspaceHref(settingsRoutes.devices, workspaceId)}>Manage folders <Icon name="right" size={14}/></Link></Button>}
        </div>}
        <FolderLinkDialog links={links}/>
      </SetupStep>

      <SetupStep number={3} complete={recording} title={recording ? 'Reno is recording' : 'Check that it works'}>
        <p>{recording ? 'New actions show up in the inbox within seconds.'
          : 'Ask an agent to do something in a linked folder, such as comment on a pull request. Its status changes here within seconds.'}</p>
        <Callout size="sm" title="Cursor and Codex CLI are in beta" className="mt-(--space-5)">
          They’re tested less than Claude Code, so Reno may miss some of their actions.
        </Callout>
        <ul className="setupRows" aria-label="Agents">
          {agentRows.map(({ agent, name, state, status, hint }) => <li key={agent} className="setupRow" data-state={state}>
            <span className="setupRowIcon"><Logo name={agent} size={18}/></span>
            <span className="setupRowMain">
              <strong>{name}</strong>
              {hint && <span>{hint}</span>}
            </span>
            <span className="setupRowState" role="status">{state === 'recording' && <StatusDot/>}{status}</span>
          </li>)}
        </ul>
      </SetupStep>
    </SetupSteps>
  </>;
}
