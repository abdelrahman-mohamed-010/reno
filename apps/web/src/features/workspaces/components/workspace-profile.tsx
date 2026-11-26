import { AvatarUpload, Button, Confirm, Field, Form, FormActions, FormError, Input, PageHeader, SettingRow, SettingsGroup } from '@reno/ui';
import type { WorkspaceOption } from '@reno/core';
import type { Id } from '@/lib/convex';
import type { Toast } from '@/lib/feedback';
import { useWorkspaceProfile } from '../hooks/use-workspace-profile';

/** The workspace's own page: its name and logo, what it keeps, and deleting it. Personal settings are under your name. */
export function WorkspaceProfile({ workspace, workspaceId, toast }: { workspace: WorkspaceOption; workspaceId?: Id<'workspaces'>; toast: Toast }) {
  const { name, preview, changed, busy, reading, saving, error, fileInput, selectFile, submit, setName, clearLogo, chooseLogo, remove } =
    useWorkspaceProfile(workspace, workspaceId, toast);
  return <>
    <PageHeader title="Workspace profile" description={`Settings for ${workspace.name}. Your own settings, such as time format and theme, are under your name at the bottom left.`}/>
    <div className="settingsBlocks">
      <SettingsGroup title="Profile" description="The name and logo shown in the workspace switcher.">
        <Form className="p-(--space-8)" onSubmit={submit}>
          <AvatarUpload avatar={{ name: name.trim() || workspace.name, src: preview, size: 'lg' }}
            fileInput={fileInput} testId="workspace-logo-file" accept="image/png,image/jpeg,image/webp"
            disabled={busy} reading={reading} onChange={selectFile} onChoose={chooseLogo} onRemove={clearLogo}/>
          <Field label="Workspace name" required><Input value={name} onChange={(event) => setName(event.target.value)} maxLength={48}/></Field>
          <FormError>{error}</FormError>
          <FormActions align="start"><Button variant="primary" type="submit" disabled={!changed || busy}>{saving ? 'Saving…' : 'Save profile'}</Button></FormActions>
        </Form>
      </SettingsGroup>

      <SettingsGroup title="Data" description="What Reno keeps for this workspace, and for how long.">
        <SettingRow label="Activity" description="Captured actions, claims and their checks are kept for 14 days, then deleted."/>
        <SettingRow label="Workflow runs" description="Each run’s history is kept for 15 days."/>
        <SettingRow label="Connections" description="Integration tokens are stored encrypted and used only for this workspace."/>
      </SettingsGroup>

      {remove && <SettingsGroup title="Danger zone" danger>
        <SettingRow label={`Delete ${workspace.name}`}
          description="Removes its activity, claims, workflows, integrations and linked folders. Your devices stay linked to your account.">
          <Confirm label="Delete workspace" onConfirm={remove}
            description={`${workspace.name} and everything in it will be deleted. This can’t be undone.`}/>
        </SettingRow>
      </SettingsGroup>}
    </div>
  </>;
}
