import { AvatarUpload, Button, Confirm, Field, Form, FormActions, FormError, Input, PageHeader, SettingRow, SettingsGroup } from '@reno/ui';
import type { WorkspaceOption } from '@reno/core';
import type { Id } from '@/lib/convex';
import type { Toast } from '@/lib/feedback';
import { useWorkspaceProfile } from '../hooks/use-workspace-profile';

export function WorkspaceProfile({ workspace, workspaceId, toast }: { workspace: WorkspaceOption; workspaceId?: Id<'workspaces'>; toast: Toast }) {
  const { name, preview, changed, busy, reading, saving, error, fileInput, selectFile, submit, setName, clearLogo, chooseLogo, remove } =
    useWorkspaceProfile(workspace, workspaceId, toast);
  return <>
    <PageHeader title="Workspace profile" description="Manage your workspace name and logo."/>
    <SettingsGroup>
      <Form className="p-(--space-6)" onSubmit={submit}>
        <AvatarUpload avatar={{ name: name.trim() || workspace.name, src: preview, size: 'lg' }}
          fileInput={fileInput} testId="workspace-logo-file" accept="image/png,image/jpeg,image/webp"
          disabled={busy} reading={reading} onChange={selectFile} onChoose={chooseLogo} onRemove={clearLogo}/>
        <Field label="Workspace name" required><Input value={name} onChange={(event) => setName(event.target.value)} maxLength={48}/></Field>
        <FormError>{error}</FormError>
        <FormActions align="start"><Button variant="primary" type="submit" disabled={!changed || busy}>{saving ? 'Saving…' : 'Save profile'}</Button></FormActions>
      </Form>
    </SettingsGroup>
    {remove && <div className="mt-(--space-8)"><SettingsGroup title="Delete workspace">
      <SettingRow label={`Delete ${workspace.name}`}
        description="Removes its activity, claims, workflows, integrations and linked folders. Your devices stay linked to your account.">
        <Confirm label="Delete workspace" onConfirm={remove}
          description={`${workspace.name} and everything in it will be deleted. This can’t be undone.`}/>
      </SettingRow>
    </SettingsGroup></div>}
  </>;
}
