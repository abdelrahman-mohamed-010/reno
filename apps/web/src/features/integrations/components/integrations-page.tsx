import { Button, Callout, Disclosure, DisclosureContent, DisclosureTrigger, Field, Form, FormActions, Icon, Input, IntegrationList, IntegrationRow, Modal, PageHeader, Select } from '@reno/ui';
import { integrationNames, integrationProviders } from '@reno/core';
import { Link } from 'react-router';
import type { WorkspacePageProps } from '@/lib/workspace';
import { dateOf, timeOf } from '@/lib/format';
import { docUrl, workspaceHref } from '@/lib/routing';
import { useIntegrationSettings } from '../hooks/use-integration-settings';
import { useGithubApp } from '../hooks/use-github-app';
import { integrationInfo } from '../lib/integration-info';
import { GithubAppPanel } from './github-app-panel';
import { SlackAccountPanel } from './slack-account-panel';
import type { ReactNode } from 'react';
/** The personal token form. Behind a disclosure when the GitHub App is the recommended way. */
function TokenSection({ tucked, open, children }: { tucked: boolean; open: boolean; children: ReactNode }) {
  if (!tucked) return <>{children}</>;
  return <Disclosure defaultOpen={open}>
    <DisclosureTrigger asChild>
      <Button variant="ghost" className="group w-full justify-start">
        <span className="transition-transform group-data-[state=open]:rotate-90" aria-hidden><Icon name="right" size={14}/></span>
        Use a personal access token instead
      </Button>
    </DisclosureTrigger>
    <DisclosureContent className="grid gap-(--space-3) pt-(--space-2)">{children}</DisclosureContent>
  </Disclosure>;
}

const sentryRegions = [{ value: 'us', label: 'United States' }, { value: 'de', label: 'European Union' }];

export function Integrations(scope: WorkspacePageProps) {
  const { snapshot, workspaceId, workspaceName } = scope;
  const { selected, connection, serverEmail, region, pending, connecting, select, setRegion, close, submit, remove } = useIntegrationSettings(scope);
  const details = selected && integrationInfo[selected];
  const app = useGithubApp(scope);
  // With the app available, the personal token becomes the advanced option.
  const tokenTucked = selected === 'github' && app.available;
  return <>
    <PageHeader title="Integrations" description={`Manage service connections for ${workspaceName}.`}/>
    <IntegrationList>
      {integrationProviders.map((provider) => {
        const entry = snapshot.integrations.find((item) => item.provider === provider);
        const fallback = provider === 'email' && serverEmail ? 'Server sender' : 'Disconnected';
        const status = entry?.error ? 'Needs attention' : entry?.connected ? 'Connected' : fallback;
        return <IntegrationRow key={provider} service={provider} label={integrationNames[provider]} description={integrationInfo[provider].description}
          status={status} tone={entry?.error ? 'warn' : entry?.connected ? 'ok' : 'mute'} onClick={() => select(provider)}/>;
      })}
    </IntegrationList>
    {selected && details && <Modal open onOpenChange={(open) => { if (!open) close(); }}
      title={integrationNames[selected]} description={details.description}>
      {tokenTucked && <GithubAppPanel app={app}/>}
      {selected === 'github' && app.warning && <p role="status" className="problemText">{app.warning}</p>}
      <TokenSection tucked={tokenTucked} open={app.usesToken}>
        {connection?.lastSyncAt && <p>Last successful read {dateOf(connection.lastSyncAt)} at {timeOf(connection.lastSyncAt)}.</p>}
        {connection?.error && <p role="status" className="problemText">{connection.error}</p>}
        {selected === 'email' && !connection?.connected && serverEmail && <Callout size="sm">
          Until you connect your own, workflow emails come from this Reno server’s sender.
        </Callout>}
        <Form onSubmit={submit}>
          <Field label={details.tokenLabel} description={details.tokenHint} required>
            <Input name="token" type="password" autoComplete="off" maxLength={2048}/>
          </Field>
          {!pending && <Link className="textLink justify-self-start text-sm" to={workspaceHref(docUrl(selected), workspaceId)}>
            <Icon name="book" size={13}/>Read the setup guide
          </Link>}
          {selected === 'vercel' && <>
            <Field label="Project name or ID" required><Input name="project"/></Field>
            <Field label="Team ID" optional><Input name="team"/></Field>
          </>}
          {selected === 'email' && <Field label="Sender" description="An address on a domain you verified in Resend. Reno sends a test email to you when you connect." required>
            <Input name="sender" placeholder="Reno <reno@acme.dev>" defaultValue={connection?.sender} maxLength={200} autoCapitalize="none" spellCheck={false}/>
          </Field>}
          {selected === 'sentry' && <>
            <Field label="Organization slug" required><Input name="organization" placeholder="acme-team" defaultValue={connection?.sentry?.organization} maxLength={63} autoCapitalize="none" spellCheck={false}/></Field>
            <Field label="Data region" compact>
              <Select label="Sentry data region" value={region} options={sentryRegions} onChange={setRegion}/>
            </Field>
          </>}
          <FormActions>
            {connection?.connected && <Button variant="danger" disabled={pending} onClick={remove}>Disconnect</Button>}
            <Button type="submit" variant="primary" disabled={pending}>{connecting ? 'Connecting…' : connection?.connected ? selected === 'email' ? 'Save' : 'Replace token' : 'Connect'}</Button>
          </FormActions>
        </Form>
      </TokenSection>
      {selected === 'slack' && connection?.connected && <SlackAccountPanel scope={scope} connection={connection}/>}
    </Modal>}
  </>;
}
