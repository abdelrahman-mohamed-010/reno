import { Link } from 'react-router';
import { Button, Callout, Chip, Icon, Logo, PageHeader, SetupStep, SetupSteps } from '@reno/ui';
import type { Snapshot } from '@reno/core';
import type { Id } from '@/lib/convex';
import { settingsRoutes, workspaceHref } from '@/lib/routing';
import type { Toast } from '@/lib/feedback';
import { useCollectorSetup } from '../hooks/use-collector-setup';

export function Onboarding({ snapshot, workspaceId, workspaceName, siteUrl, toast }: {
  snapshot: Snapshot; workspaceId?: Id<'workspaces'>; workspaceName: string; siteUrl: string; toast: Toast;
}) {
  const { devices, linked, folderLinked, folderPending, folderHint, command, busy, link, showSetup, toggleSetup } =
    useCollectorSetup(snapshot, siteUrl, toast);
  return <>
    <PageHeader title="Link agents" description={`Capture what your coding agents do in ${workspaceName}.`} action={<Button asChild><Link to={workspaceHref('/inbox', workspaceId)}>Open inbox <Icon name="arrow" size={14}/></Link></Button>}/>
    <SetupSteps>
      <SetupStep title="Account ready">
        <p>{snapshot.user?.login ? `Signed in as ${snapshot.user.login}.` : 'Your Reno account is signed in.'}</p>
      </SetupStep>
      <SetupStep number={2} complete={linked} title={linked ? `${devices.length} ${devices.length === 1 ? 'device' : 'devices'} linked to your account` : 'Link your agents'}>
          {linked && <>
            <ul className="mb-(--space-3) flex flex-wrap gap-(--space-2)" aria-label="Linked devices">
              {devices.map(({ id, label }) => <li key={id} className="min-w-0 max-w-full [&>.uiChip]:max-w-full"><Chip tone="ok" icon="good"><span className="truncate">{label}</span></Chip></li>)}
            </ul>
            <p>Linked devices are available in all your Reno workspaces.</p>
            <Button variant="ghost" disabled={busy} aria-expanded={showSetup} aria-controls="collector-setup" className="max-w-full whitespace-normal text-left"
              onClick={toggleSetup}>
              <Icon name={showSetup ? 'up' : 'down'} size={14}/>Add another device or update a collector
            </Button>
          </>}
          <div id="collector-setup" hidden={linked && !showSetup} className={linked ? 'mt-(--space-3)' : ''}>
            <p className="mb-(--space-2) flex flex-wrap items-center gap-(--space-3)" aria-label="Supported agents">
              <span className="text-ink-3">Works with</span>
              <span className="inline-flex items-center gap-(--space-2)"><Logo name="claude" size={16}/>Claude Code</span>
              <span className="inline-flex items-center gap-(--space-2)"><Logo name="cursor" size={16}/>Cursor</span>
            </p>
            <Callout size="sm" title="Cursor is in beta" className="mb-(--space-3)">It’s tested less than Claude Code, so Reno may miss some of Cursor’s actions.</Callout>
            <p>Run the setup command once on each device you want to link. It sets up every supported agent it finds on that device. It works from any folder with Node.js 22.18 or newer.</p>
            {command && <pre className="command">{command}</pre>}
            <div className="stepActions">
              <Button disabled={busy || !siteUrl} onClick={link} variant={linked ? 'default' : 'primary'}><Icon name="copy" size={14}/>{busy ? 'Creating command…' : 'Copy setup command'}</Button>
            </div>
            {command && <p className="stepHint">This code expires in 10 minutes.</p>}
          </div>
      </SetupStep>
      <SetupStep number={3} complete={folderLinked} title={folderLinked ? `Folders linked in ${workspaceName}` : folderPending ? `Confirm a folder in ${workspaceName}` : `Link a folder in ${workspaceName}`}>
          <p>{folderHint}</p>
          {linked && <Button asChild variant={folderLinked || folderPending ? 'default' : 'primary'}><Link to={workspaceHref(settingsRoutes.devices, workspaceId)}>
            {snapshot.folders.length ? 'Manage linked folders' : 'Link a folder'} <Icon name="right" size={14}/>
          </Link></Button>}
      </SetupStep>
    </SetupSteps>
  </>;
}
