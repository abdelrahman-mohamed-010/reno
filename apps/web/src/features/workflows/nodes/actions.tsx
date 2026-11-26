import type { NodeType } from '@reno/core';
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
