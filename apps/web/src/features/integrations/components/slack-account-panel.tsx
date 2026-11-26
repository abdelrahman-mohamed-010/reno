import { Button, Callout, Chip, Field, Form, FormActions, Input, SettingRow, Switch } from '@reno/ui';
import type { Integration } from '@reno/core';
import type { WorkspacePageProps } from '@/lib/workspace';
import { useSlackAccount } from '../hooks/use-slack-account';

/**
 * Your own Slack account, so Reno can delete or edit what the agent sent as you. Optional: the Reno app keeps sending
 * alerts either way. See docs/slack-as-you.md.
 */
export function SlackAccountPanel({ scope, connection }: { scope: Pick<WorkspacePageProps, 'toast' | 'workspaceId'>; connection?: Integration }) {
  const slack = useSlackAccount(scope, connection);
  const { account } = slack;
  return <section className="grid gap-(--space-4) border-t border-line pt-(--space-5)" aria-labelledby="slack-account-title">
    <div className="flex flex-wrap items-center gap-2">
      <strong id="slack-account-title">Your Slack account</strong>
      {account ? <Chip tone={account.error ? 'warn' : 'ok'}>{account.error ? 'Needs attention' : 'Added'}</Chip> : <Chip tone="mute">Optional</Chip>}
    </div>
    {!account && <p className="text-ink-2">
      The agent sends Slack messages as you, so only your own account can delete or edit them. Add it to undo or fix those
      messages from Reno, and to post corrections as you.
    </p>}
    {account && <>
      {account.error && <p role="status" className="problemText">{account.error}</p>}
      <SettingRow label={`Connected as ${account.name ? `@${account.name}` : 'you'}`}
        description={slack.editable.length
          ? `Delete messages the agent sent as you. Edit them in: ${slack.editable.join(', ').toLowerCase()}.`
          : 'Delete messages the agent sent as you. To edit them too, add a history scope such as channels:history.'}/>
      <SettingRow label="Post corrections as you" description="Corrections you post go out from your Slack account, as you. Off: they come from the Reno app.">
        <Switch label="Post corrections as you" checked={account.correctionsAsYou} disabled={slack.busy} onChange={slack.setCorrectionsAsYou}/>
      </SettingRow>
      {account.warning && <Callout size="sm" tone="warn">{account.warning}</Callout>}
    </>}
    {slack.showForm ? <Form onSubmit={slack.submit}>
      <Field label="User OAuth Token" required
        description="In your Slack app, add chat:write under User Token Scopes (and channels:history to edit), reinstall it, then copy the token that starts with xoxp-.">
        <Input name="slackUserToken" type="password" autoComplete="off" maxLength={600} placeholder="xoxp-…"/>
      </Field>
      <Callout size="sm">This token can post as you anywhere you can post. Reno only uses it on messages it recorded the agent sending, after you confirm.</Callout>
      <FormActions>
        {account && <Button disabled={slack.busy} onClick={slack.cancelReplace}>Cancel</Button>}
        <Button type="submit" variant="primary" disabled={slack.busy}>{slack.busy ? 'Checking…' : account ? 'Replace token' : 'Add account'}</Button>
      </FormActions>
    </Form> : <FormActions>
      <Button variant="danger" disabled={slack.busy} onClick={slack.remove}>Remove</Button>
      <Button disabled={slack.busy} onClick={slack.replace}>Replace token</Button>
    </FormActions>}
  </section>;
}
