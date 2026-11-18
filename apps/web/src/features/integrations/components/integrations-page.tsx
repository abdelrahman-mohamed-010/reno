import { Button, Field, Form, FormActions, Icon, Input, IntegrationList, IntegrationRow, Modal, NoticePanel, PageHeader, Select } from '@reno/ui';
import { providerNames, providers, type Provider } from '@reno/core';
import type { WorkspacePageProps } from '@/lib/workspace';
import { dateOf, timeOf } from '@/lib/format';
import { useIntegrationSettings } from '../hooks/use-integration-settings';

const connectionInfo: Record<Provider, { description: string; scopes: string; docs: string; label: string }> = {
  github: { description: 'Check the agent’s claims about pull requests and CI, load its comments, and undo them.', scopes: 'Read access to pull requests, checks and commit statuses in the repositories the agent works in. Undo also needs write access to issues and pull requests.', docs: 'https://docs.github.com/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens', label: 'Personal access token' },
  slack: { description: 'Send activity alerts and session summaries to a DM or channel.', scopes: 'Posting uses chat:write. DMs use users:read and im:write, and Send to me uses users:read.email. Channel selection uses channels:read or groups:read. Invite the Slack app to the destination channel.', docs: 'https://docs.slack.dev/reference/methods/chat.postMessage/', label: 'Slack access token' },
  linear: { description: 'Check the agent’s claims about issues, load its comments, and undo them.', scopes: 'Read access to the teams the agent works in. Undo also needs permission to delete comments and issues.', docs: 'https://linear.app/developers/graphql', label: 'Linear API key' },
  vercel: { description: 'Manage the Vercel project connection for this workspace.', scopes: 'A token with read access to the target project.', docs: 'https://vercel.com/docs/rest-api', label: 'Vercel access token' },
  sentry: { description: 'Check captured issue resolutions against Sentry events.', scopes: 'A Sentry token with event:read for this organization and its projects.', docs: 'https://docs.sentry.io/api/permissions/', label: 'Sentry access token' },
};
const sentryRegions = [{ value: 'us', label: 'United States' }, { value: 'de', label: 'European Union' }];

export function Integrations(scope: WorkspacePageProps) {
  const { snapshot, workspaceName } = scope;
  const { selected, connection, region, pending, connecting, select, setRegion, close, submit, remove } = useIntegrationSettings(scope);
  const details = selected && connectionInfo[selected];
  return <>
    <PageHeader title="Integrations" description={`Manage service connections for ${workspaceName}.`}/>
    <IntegrationList>
      {providers.map((provider) => {
        const entry = snapshot.integrations.find((item) => item.provider === provider);
        const status = entry?.error ? 'Needs attention' : entry?.connected ? 'Connected' : 'Disconnected';
        return <IntegrationRow key={provider} service={provider} label={providerNames[provider]} description={connectionInfo[provider].description}
          status={status} tone={entry?.error ? 'warn' : entry?.connected ? 'ok' : 'mute'} onClick={() => select(provider)}/>;
      })}
    </IntegrationList>
    {selected && details && <Modal open onOpenChange={(open) => { if (!open) close(); }} title={providerNames[selected]} description={details.description}>
      <NoticePanel title="Permissions" action={<a href={details.docs} target="_blank" rel="noreferrer">Provider documentation <Icon name="arrow" size={13}/></a>}>
        {details.scopes}
      </NoticePanel>
        {connection?.lastSyncAt && <p>Last successful read {dateOf(connection.lastSyncAt)} at {timeOf(connection.lastSyncAt)}.</p>}
        {connection?.error && <p role="status" className="problemText">{connection.error}</p>}
        <Form onSubmit={submit}>
          <Field label={details.label} required><Input name="token" type="password" autoComplete="off" maxLength={2048}/></Field>
          {selected === 'vercel' && <>
            <Field label="Project name or ID" required><Input name="project"/></Field>
            <Field label="Team ID" optional><Input name="team"/></Field>
          </>}
          {selected === 'sentry' && <>
            <Field label="Organization slug" required><Input name="organization" defaultValue={connection?.sentry?.organization} maxLength={63} autoCapitalize="none" spellCheck={false}/></Field>
            <Field label="Data region" compact>
              <Select label="Sentry data region" value={region} options={sentryRegions} onChange={setRegion}/>
            </Field>
          </>}
          <FormActions>
            {connection?.connected && <Button variant="danger" disabled={pending} onClick={remove}>Disconnect</Button>}
            <Button type="submit" variant="primary" disabled={pending}>{connecting ? 'Connecting…' : connection?.connected ? 'Replace token' : 'Connect'}</Button>
          </FormActions>
        </Form>
    </Modal>}
  </>;
}
