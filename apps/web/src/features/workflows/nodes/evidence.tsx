import type { NodeType } from '@reno/core';
import { ChoiceField, NumberField, ToggleField } from './fields';
import type { FormProps, Registry, StepNote } from './types';

const cantTell: StepNote = {
  tone: 'info', text: 'When Reno can’t be sure, such as when it can’t tell which pull request this is, the run takes “Can’t tell”. Nothing is ever treated as failed without evidence.',
};

function CiForm({ settings, onChange }: FormProps<'ev.ci'>) {
  return <ToggleField label="Wait for CI to finish" description="If checks are still running, look again every 5 minutes for up to an hour."
    checked={settings.waitForResult} onChange={(waitForResult) => onChange({ ...settings, waitForResult })}/>;
}

function SentryForm({ settings, onChange, context }: FormProps<'ev.sentry'>) {
  return <>
    <ChoiceField label="Count events" value={settings.window} onChange={(window) => onChange({ ...settings, window })}
      options={[{ value: 'since_item', label: 'Since the agent’s action' }, { value: 'last_hour', label: 'In the last hour' }, { value: 'last_day', label: 'In the last day' }]}/>
    <NumberField label="More than" description="Events above this number take “More”. 0 means any new event." value={settings.threshold} min={0} max={100_000} error={context.issues.threshold}
      onChange={(threshold) => onChange({ ...settings, threshold }, 'threshold')}/>
  </>;
}

export const evidenceEntries = {
  'ev.ci': {
    type: 'ev.ci', label: 'Check CI', glyph: { icon: 'checks' }, keywords: ['github', 'actions', 'tests', 'build', 'green'],
    description: 'Did CI pass on the pull request or commit? Continues on Passed, Failed or Can’t tell.',
    summary: (settings) => settings.waitForResult ? 'Waits for running checks' : 'As it is now',
    notes: () => [cantTell],
    Form: CiForm,
  },
  'ev.pull_request': {
    type: 'ev.pull_request', label: 'Check pull request', glyph: { icon: 'pr' }, keywords: ['github', 'merged', 'closed', 'open'],
    description: 'Is the pull request open, merged or closed? Uses the claim’s or the action’s pull request.',
    summary: () => 'Open, merged or closed',
    notes: () => [cantTell],
  },
  'ev.branch': {
    type: 'ev.branch', label: 'Check branch', glyph: { icon: 'branch' }, keywords: ['github', 'unmerged', 'commits', 'push'],
    description: 'Does the session’s branch have commits that aren’t in the default branch?',
    summary: () => 'Unmerged commits',
    notes: () => [cantTell, { tone: 'info', text: 'Only what’s pushed to GitHub counts. A deleted or never-pushed branch can’t be compared, so it takes “Can’t tell”.' }],
  },
  'ev.sentry': {
    type: 'ev.sentry', label: 'Count Sentry events', glyph: { logo: 'sentry' }, tone: 'evidence', keywords: ['sentry', 'errors', 'regression'],
    description: 'Counts new events for the Sentry issue the agent resolved, or the one its claim named.',
    summary: ({ threshold, window }) => `${threshold ? `More than ${threshold}` : 'Any'} ${window === 'since_item' ? 'since the action' : window === 'last_hour' ? 'in an hour' : 'in a day'}`,
    portLabel: (port, settings) => port.id === 'above' ? (settings.threshold ? `More than ${settings.threshold}` : 'Any') : port.id === 'within' ? (settings.threshold ? `${settings.threshold} or fewer` : 'None') : port.label,
    notes: () => [cantTell],
    Form: SentryForm,
  },
} satisfies Pick<Registry, Extract<NodeType, `ev.${string}`>>;
