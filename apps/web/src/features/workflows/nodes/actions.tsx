import { useState } from 'react';
import { Button, Field, Icon, Input } from '@reno/ui';
import type { NodeType } from '@reno/core';
import { GithubPickerInput } from '../components/github-picker-input';
import { useWebhookPing } from '../hooks/use-webhook-ping';
import { ChoiceField, FormatField, HeadlineField, MessagePreview, NumberField, QuietHoursField, SlackTargetField, ToggleField } from './fields';
import type { FormProps, Registry, StepNote } from './types';

const content: StepNote = {
  tone: 'info', text: 'Your headline comes first. What follows depends on the trigger: an alert about the action, the claim with its evidence and correction, a session summary, or a digest. Reno writes that part from what it checked, never AI, so a message can’t misstate it.',
};
const slackStays: StepNote = { tone: 'warn', title: 'Slack messages can’t be taken back', text: 'Once Reno sends it, the message stays in Slack. Check where it goes before you turn the workflow on.' };
const slackStay: StepNote = {
  tone: 'info', title: 'Slack messages stay', text: 'The agent sent them as you, so deleting them needs your own Slack account. Switch on Delete Slack messages once it’s added in Integrations.',
};
const minutes = (count: number) => `${count} minute${count === 1 ? '' : 's'}`;

function generateSigningSecret() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return `whsec_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function SlackForm({ settings, onChange, context }: FormProps<'act.slack'>) {
  return <>
    <SlackTargetField value={settings.to} context={context} onChange={(to) => onChange({ ...settings, to })}/>
    <ToggleField label="Reply in the item’s thread" description="When Reno already sent a message about this item there, reply under it."
      checked={settings.inThread} onChange={(inThread) => onChange({ ...settings, inThread })}/>
    <QuietHoursField value={settings.quietHours} onChange={(quietHours) => onChange({ ...settings, quietHours })}/>
    <HeadlineField value={settings.note} context={context} onChange={(note, coalesce) => onChange({ ...settings, note }, coalesce)}/>
    <FormatField value={settings.format} onChange={(format) => onChange({ ...settings, format })}/>
    <MessagePreview headline={settings.note} format={settings.format} context={context} slack/>
  </>;
}

function EmailForm({ settings, onChange, context }: FormProps<'act.email'>) {
  return <>
    <QuietHoursField value={settings.quietHours} onChange={(quietHours) => onChange({ ...settings, quietHours })}/>
    <HeadlineField value={settings.note} context={context} onChange={(note, coalesce) => onChange({ ...settings, note }, coalesce)}/>
    <FormatField value={settings.format} onChange={(format) => onChange({ ...settings, format })}/>
    <MessagePreview headline={settings.note} format={settings.format} context={context} slack={false}/>
  </>;
}

function WebhookForm({ settings, onChange, context }: FormProps<'act.webhook'>) {
  const [copied, setCopied] = useState(false);
  const { ping, busy, result, reset } = useWebhookPing(context.workspaceId);
  const copySecret = () => {
    if (!settings.signingSecret) return;
    void navigator.clipboard.writeText(settings.signingSecret);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };
  const canPing = Boolean(settings.url.trim()) && !context.issues.url && !busy;
  return <>
    <Field label="Webhook URL" description="A public HTTPS endpoint (n8n, Zapier, Make, CI, or your own API)." error={context.issues.url}>
      <Input type="url" value={settings.url} maxLength={500} placeholder="https://hooks.example.com/reno"
        onChange={(event) => { reset(); onChange({ ...settings, url: event.currentTarget.value }, 'url'); }}/>
    </Field>
    <Field label="Signing secret" optional
      description="Signs the raw JSON body with HMAC-SHA256 in X-Reno-Signature-256 (t=<timestamp>,v1=<hex>).">
      <div className="grid gap-(--space-2)">
        <Input value={settings.signingSecret} maxLength={200} placeholder="whsec_…"
          onChange={(event) => { reset(); onChange({ ...settings, signingSecret: event.currentTarget.value }, 'signingSecret'); }}/>
        <div className="flex flex-wrap gap-(--space-2)">
          <Button size="sm" onClick={() => { reset(); onChange({ ...settings, signingSecret: generateSigningSecret() }); }}>
            <Icon name="refresh" size={13}/>Generate secret
          </Button>
          {settings.signingSecret && <Button size="sm" variant="ghost" onClick={copySecret}>
            <Icon name={copied ? 'check' : 'copy'} size={13}/>{copied ? 'Copied' : 'Copy'}
          </Button>}
        </div>
      </div>
    </Field>
    {/* A real event, signed like the ones the step sends, with "event": "test". */}
    <div className="grid justify-items-start gap-(--space-2)">
      <Button size="sm" disabled={!canPing} onClick={() => void ping(settings.url, settings.signingSecret)}>
        <Icon name="send" size={13}/>{busy ? 'Sending…' : 'Send a test event'}
      </Button>
      {result && <p role="status" className={`text-sm ${result.ok ? 'text-ok' : 'text-warn'}`}>
        {result.ok ? `Delivered: HTTP ${result.status} in ${result.latencyMs} ms${result.signed ? ', signed' : ''}.` : result.error}
      </p>}
    </div>
    <ChoiceField label="Payload" value={settings.format} onChange={(format) => onChange({ ...settings, format })}
      description={settings.format === 'short' ? 'Compact event metadata and summary.' : 'Full event metadata, evidence, and chronological session/digest actions.'}
      options={[{ value: 'detailed', label: 'Detailed JSON' }, { value: 'short', label: 'Short JSON' }]}/>
    <HeadlineField label="Custom message field" value={settings.note} context={context}
      description="Optional text sent as `message` in the JSON payload. Add fields below and Reno fills them in."
      onChange={(note, coalesce) => onChange({ ...settings, note }, coalesce)}/>
  </>;
}

function CommentForm({ settings, onChange, context }: FormProps<'act.comment'>) {
  return <>
    <ChoiceField label="Post on" value={settings.target} error={context.issues.target}
      onChange={(target) => onChange({ ...settings, target })}
      description="Auto posts where the event happened, or on both linked GitHub & Linear targets when a session ends."
      options={[
        { value: 'auto', label: 'Auto (linked GitHub & Linear)' },
        { value: 'github', label: 'GitHub PR or issue' },
        { value: 'linear', label: 'Linked Linear issue' },
        { value: 'both', label: 'Both GitHub & Linear' },
      ]}/>
    <ToggleField label="Include Reno’s summary" description="Appends Reno’s structured Markdown summary (session timeline, claim evidence, or action alert)."
      checked={settings.includeSummary} onChange={(includeSummary) => onChange({ ...settings, includeSummary })}/>
    <HeadlineField label={settings.includeSummary ? 'Comment intro' : 'Comment'} maxLength={2000} optional={settings.includeSummary}
      value={settings.note} context={context}
      description={settings.includeSummary ? 'Shown above Reno’s summary in Markdown. Add fields below.' : 'Posted as Markdown on the PR or issue. Add fields below.'}
      onChange={(note, coalesce) => onChange({ ...settings, note }, coalesce)}/>
  </>;
}

function GithubRequestReviewForm({ settings, onChange, context }: FormProps<'act.github_request_review'>) {
  return <>
    <GithubPickerInput kind="user" label="GitHub reviewers" placeholder="Type @username to search…"
      description="Type @ to search teammates and GitHub users, or press Enter to add. PR authors are skipped automatically."
      values={settings.reviewers} context={context} error={context.issues.reviewers}
      onChange={(reviewers) => onChange({ ...settings, reviewers })}/>
    <GithubPickerInput kind="team" label="Team reviewers" placeholder="Type @org/team or team slug…"
      description="Search connected org teams or type a team slug (e.g. security-team) and press Enter."
      values={settings.teamReviewers} context={context}
      onChange={(teamReviewers) => onChange({ ...settings, teamReviewers })}/>
    <ToggleField label="Match CODEOWNERS"
      description="Reads the repository’s CODEOWNERS file and requests review from owners matching the PR’s changed files."
      checked={settings.useCodeowners} onChange={(useCodeowners) => onChange({ ...settings, useCodeowners })}/>
  </>;
}

function GithubDraftPrForm({ settings, onChange, context }: FormProps<'act.github_draft_pr'>) {
  return <HeadlineField label="Comment on the PR" optional value={settings.note} context={context}
    placeholder="Moved to draft by Reno: {agent} touched {repository} ({branch}) — please review before merging."
    description="Optional comment posted on the pull request after moving it to draft. Leave empty to convert silently."
    onChange={(note, coalesce) => onChange({ ...settings, note }, coalesce)}/>;
}

function MarkForm({ settings, onChange }: FormProps<'act.mark'>) {
  return <ChoiceField label="Mark it" value={settings.as} onChange={(as) => onChange({ ...settings, as })}
    options={[{ value: 'attention', label: 'Needs attention' }, { value: 'reviewed', label: 'Reviewed' }]}/>;
}

function UndoForm({ settings, onChange, context }: FormProps<'act.undo'>) {
  return <>
    <ToggleField label="Delete comments" description="The agent’s GitHub and Linear comments." error={context.issues.comments}
      checked={settings.comments} onChange={(comments) => onChange({ ...settings, comments })}/>
    <ToggleField label="Close pull requests" description="Pull requests the agent opened. The branch stays." checked={settings.pullRequests}
      onChange={(pullRequests) => onChange({ ...settings, pullRequests })}/>
    <ToggleField label="Move Linear issues to the trash" description="Issues the agent created. Linear keeps them for 30 days." checked={settings.issues}
      onChange={(issues) => onChange({ ...settings, issues })}/>
    <ToggleField label="Delete Slack messages" description="Messages the agent sent as you. Needs your Slack account in Integrations." error={context.issues.slackMessages}
      checked={settings.slackMessages} onChange={(slackMessages) => onChange({ ...settings, slackMessages })}/>
    <NumberField label="Cancel window (minutes)" description="Time you have to cancel before Reno acts." value={settings.cancelMinutes} min={2} max={60}
      onChange={(cancelMinutes) => onChange({ ...settings, cancelMinutes }, 'cancelMinutes')}/>
    <ToggleField label="Let Reno do this on its own" error={context.issues.optIn}
      description="Only for claims Reno confirmed are false. You can cancel during the window, and each change is in the run history."
      checked={settings.optIn} onChange={(optIn) => onChange({ ...settings, optIn })}/>
  </>;
}

function CorrectionForm({ settings, onChange, context }: FormProps<'act.correction'>) {
  return <>
    <NumberField label="Cancel window (minutes)" description="Time you have to cancel before Reno posts." value={settings.cancelMinutes} min={2} max={60}
      onChange={(cancelMinutes) => onChange({ ...settings, cancelMinutes }, 'cancelMinutes')}/>
    <ToggleField label="Let Reno post on its own" error={context.issues.optIn}
      description="Only for claims Reno confirmed are false. The reply goes where the agent made the claim."
      checked={settings.optIn} onChange={(optIn) => onChange({ ...settings, optIn })}/>
  </>;
}

function webhookHost(raw: string): string {
  try { return new URL(raw.trim()).host; } catch { return ''; }
}

export const actionEntries = {
  'act.slack': {
    type: 'act.slack', label: 'Send a Slack message', glyph: { logo: 'slack' }, keywords: ['dm', 'channel', 'notify', 'alert', 'thread'],
    description: 'A DM or a channel message, or a reply in the item’s thread.',
    summary: (settings) => settings.to ? `To ${settings.to.name}` : 'Choose where it goes',
    notes: () => [content, slackStays],
    Form: SlackForm,
  },
  'act.email': {
    type: 'act.email', label: 'Send an email', glyph: { icon: 'mail' }, keywords: ['email', 'notify', 'resend'],
    description: 'An email to the address you sign in to Reno with.',
    summary: () => 'To you',
    notes: () => [content],
    Form: EmailForm,
  },
  'act.webhook': {
    type: 'act.webhook', label: 'Call a webhook', glyph: { icon: 'webhook' }, keywords: ['http', 'post', 'hmac', 'api', 'zapier', 'n8n', 'make', 'json'],
    description: 'Sends a signed HMAC-SHA256 JSON payload to any public HTTPS endpoint.',
    summary: (settings) => {
      const host = webhookHost(settings.url);
      if (!host) return 'Enter webhook URL';
      return `${host}${settings.signingSecret ? ' · signed' : ''}`;
    },
    notes: (settings) => [{
      tone: 'info',
      title: 'Signed JSON delivery',
      text: settings.signingSecret
        ? 'Reno sends X-Reno-Event, X-Reno-Delivery, X-Reno-Timestamp, and X-Reno-Signature-256 (HMAC-SHA256 over "<timestamp>.<raw body>"). Secrets are redacted from payload text.'
        : 'Reno sends X-Reno-Event, X-Reno-Delivery, and X-Reno-Timestamp headers. Add a signing secret to verify requests with HMAC-SHA256.',
    }],
    Form: WebhookForm,
  },
  'act.comment': {
    type: 'act.comment', label: 'Comment on GitHub or Linear', glyph: { icon: 'comment' }, keywords: ['github', 'linear', 'pr', 'issue', 'reply', 'timeline', 'summary'],
    description: 'Posts a Markdown comment or session timeline on the linked GitHub PR/issue and/or Linear issue.',
    summary: (settings) => ({
      auto: 'Auto (GitHub & Linear)',
      github: 'GitHub PR or issue',
      linear: 'Linked Linear issue',
      both: 'GitHub & Linear',
    }[settings.target]),
    notes: () => [{
      tone: 'info',
      title: 'Automatic target linking',
      text: 'Reno finds the GitHub PR/issue from the action or session, and matches Linear issues directly or from keys like ENG-214 in the branch name or PR title.',
    }],
    Form: CommentForm,
  },
  'act.github_request_review': {
    type: 'act.github_request_review', label: 'Request PR reviewers', glyph: { icon: 'userPlus' }, keywords: ['github', 'codeowners', 'review', 'assign', 'team', 'pr'],
    description: 'Requests review from teammates, GitHub teams, or matching CODEOWNERS on the pull request.',
    summary: (settings) => {
      const parts = [
        ...settings.reviewers.map((r) => `@${r}`),
        ...settings.teamReviewers.map((t) => `team:${t}`),
        ...(settings.useCodeowners ? ['CODEOWNERS'] : []),
      ];
      if (!parts.length) return 'Choose reviewers';
      return parts.length <= 3 ? parts.join(', ') : `${parts.slice(0, 2).join(', ')} +${parts.length - 2}`;
    },
    notes: () => [{
      tone: 'info',
      text: 'Skips the PR author and anyone already requested. When using CODEOWNERS, the GitHub connection needs read access to repository contents.',
    }],
    Form: GithubRequestReviewForm,
  },
  'act.github_draft_pr': {
    type: 'act.github_draft_pr', label: 'Convert PR to draft', glyph: { icon: 'prDraft' }, keywords: ['github', 'draft', 'block', 'merge', 'guard', 'pr'],
    description: 'Demotes an open pull request to Draft so it can’t be merged before human review.',
    summary: (settings) => settings.note.trim() ? 'Draft + PR comment' : 'Convert open PR to draft',
    notes: () => [{
      tone: 'warn',
      title: 'Changes the PR on GitHub',
      text: 'Converts the open pull request to Draft via GitHub’s GraphQL API. Merged, closed, or already-draft PRs are left alone.',
    }],
    Form: GithubDraftPrForm,
  },
  'act.mark': {
    type: 'act.mark', label: 'Mark item', glyph: { icon: 'flag' }, keywords: ['needs attention', 'reviewed', 'flag', 'inbox'],
    description: 'Puts the item in Needs attention with this workflow as the reason, or marks it reviewed.',
    summary: (settings) => settings.as === 'attention' ? 'Needs attention' : 'Reviewed',
    notes: (settings) => settings.as === 'reviewed'
      ? [{ tone: 'info', text: 'Reno never marks an item reviewed while it needs attention for another reason, such as a failed write or a claim that didn’t match.' }]
      : [{ tone: 'info', text: 'The item shows “Workflow: <this workflow’s name>” as why it’s there.' }],
    Form: MarkForm,
  },
  'act.undo': {
    type: 'act.undo', label: 'Undo the agent’s action', glyph: { icon: 'undo' }, tone: 'danger', keywords: ['delete', 'close', 'trash', 'remove', 'revert'],
    description: 'Deletes the agent’s comment or Slack message, closes its pull request or trashes its issue, after a cancel window.',
    summary: (settings) => `After ${minutes(settings.cancelMinutes)}${settings.optIn ? '' : ' · not opted in'}`,
    notes: (settings) => [
      { tone: 'bad', title: 'Deletes things on its own', text: `When Reno confirms the claim is false, it waits ${minutes(settings.cancelMinutes)}, checks again, then acts. At most 5 changes an hour per workspace.` },
      ...(settings.slackMessages ? [] : [slackStay]),
    ],
    Form: UndoForm,
  },
  'act.correction': {
    type: 'act.correction', label: 'Post the correction', glyph: { icon: 'message' }, tone: 'danger', keywords: ['reply', 'fix', 'correct'],
    description: 'Replies with Reno’s correction where the agent made the claim, after a cancel window.',
    summary: (settings) => `After ${minutes(settings.cancelMinutes)}${settings.optIn ? '' : ' · not opted in'}`,
    notes: () => [{
      tone: 'warn', title: 'Posts where people see it',
      text: 'The correction appears in the thread, pull request or issue. In Slack it’s posted as you when your Slack account is added, otherwise by the Reno app; on GitHub, by the Reno GitHub App if you use it. Reno writes it from the failed check; no AI.',
    }],
    Form: CorrectionForm,
  },
  'act.recheck': {
    type: 'act.recheck', label: 'Check the claim again', glyph: { icon: 'recheck' }, keywords: ['retry', 'again', 'follow up'],
    description: 'Runs the checks that couldn’t run before, then continues on Changed, Same or Still checking.',
    summary: () => 'Changed, same or still checking',
    notes: () => [{ tone: 'info', text: 'Only checks that couldn’t run (an integration wasn’t connected, the provider didn’t answer) run again. The new result starts no other workflow.' }],
  },
} satisfies Pick<Registry, Extract<NodeType, `act.${string}`>>;
