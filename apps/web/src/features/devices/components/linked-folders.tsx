import { Link } from 'react-router';
import { Button, Chip, Confirm, Field, Form, FormActions, Input, Modal, NoticePanel, Select, SettingRow, SettingsGroup, type Tone } from '@reno/ui';
import type { LinkedFolder, Machine } from '@reno/core';
import type { Id } from '@/lib/convex';
import { settingsRoutes, workspaceHref } from '@/lib/routing';
import { useFolderLinks } from '../hooks/use-folder-links';

export const folderState: Record<LinkedFolder['status'], { label: string; tone: Tone }> = {
  pending: { label: 'Waiting for device', tone: 'mute' },
  linked: { label: 'Linked', tone: 'ok' },
  missing: { label: 'Folder unavailable', tone: 'warn' },
  conflict: { label: 'Conflicting link', tone: 'warn' },
};

export function LinkedFolders({ folders, machines, workspaceId, onError, toast }: {
  folders: LinkedFolder[]; machines: Machine[]; workspaceId?: Id<'workspaces'>;
  onError: (error: unknown) => void; toast: (text: string) => void;
}) {
  const links = useFolderLinks({ folders, machines, workspaceId, onError, toast });
  const { active, begin, unlinkFolder } = links;
  return <SettingsGroup title="Linked folders"
    description="Agent activity under a linked folder goes to this workspace. Linking a parent folder also covers its subfolders.">
    {folders.map((folder) => {
      const machine = machines.find(({ id }) => id === folder.machineId);
      const badge = machine?.revokedAt ? { label: 'Device revoked', tone: 'mute' as const } : folderState[folder.status];
      return <SettingRow className="flex-wrap" key={folder.id} label={folder.path} labelClassName="wrap-anywhere" description={machine?.label ?? 'Device unavailable'}>
        <div className="flex flex-wrap items-center gap-(--space-4)">
          <Chip tone={badge.tone}>{badge.label}</Chip>
          <Confirm label="Unlink folder" description="Future activity from this folder will follow the remaining folder links. Existing activity is kept."
            onConfirm={() => unlinkFolder(folder.id)}>Unlink</Confirm>
        </div>
      </SettingRow>;
    })}
    <div className="settingsForm">
      {active.length ? <Button onClick={begin}>Link folder</Button>
        : <Button asChild><Link to={workspaceHref('/onboarding', workspaceId)}>Link a device first</Link></Button>}
    </div>
    <FolderLinkDialog links={links}/>
  </SettingsGroup>;
}

/** Linking a folder: the device, the path, and what to do when another workspace already has it. Shared with Link agents. */
export function FolderLinkDialog({ links }: { links: ReturnType<typeof useFolderLinks> }) {
  const { active, open, device, selected, conflict, pending, submit, setOpen, clearConflict, changeDevice, moveFolder, workspaceId } = links;
  return open && <Modal open onOpenChange={(next) => { if (!pending) setOpen(next); }} title="Link folder"
    description="Copy the parent folder’s full path on the device where your agent runs.">
    <Form onSubmit={submit}>
      <Select label="Device" value={device} onChange={changeDevice} options={active.map(({ id, label }) => ({ value: id, label }))}/>
      <Field label="Folder path" required><Input name="path" autoComplete="off" readOnly={pending} maxLength={1202} placeholder="C:\Users\you\Desktop\Example" onChange={clearConflict}/></Field>
      {selected && !selected.folderRouting && <p>This device needs the latest collector. Run a fresh <Link className="textLink" to={workspaceHref('/onboarding', workspaceId)}>setup command</Link> to upgrade it.</p>}
      {conflict ? <>
        <NoticePanel title={`Linked to ${conflict.workspaceName}`} role="status">
          Moving the folder sends future activity to this workspace. Existing activity stays in {conflict.workspaceName}.
        </NoticePanel>
        <FormActions>
          <Button asChild><Link to={workspaceHref(settingsRoutes.devices, conflict.workspaceId)} onClick={() => setOpen(false)}>Open linked workspace</Link></Button>
          <Button variant="primary" disabled={pending} onClick={moveFolder}>{pending ? 'Moving…' : 'Move to this workspace'}</Button>
        </FormActions>
      </> : <>
        <p>Start or resume Claude Code, Cursor or Codex CLI on the selected device to check the link.</p>
        <FormActions><Button type="submit" variant="primary" disabled={pending || !selected}>{pending ? 'Saving…' : 'Link folder'}</Button></FormActions>
      </>}
    </Form>
  </Modal>;
}
