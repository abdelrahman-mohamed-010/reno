import { isTimeZone, type NodeSettings, type NodeType } from '@reno/core';
import { agentChoices, appChoices, categoryChoices, ChoiceField, claimStateChoices, labelsOf, ManyField, ToggleField } from './fields';
import type { FormProps, Registry } from './types';

const list = (labels: string[], none: string) => labels.length ? labels.length > 2 ? `${labels[0]} +${labels.length - 1}` : labels.join(', ') : none;
const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const timeZones = (current: string) => {
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  return [...new Set([current, 'UTC', ...zones])].filter(isTimeZone).map((zone) => ({ value: zone, label: zone.replaceAll('_', ' ') }));
};

function ActionForm({ settings, onChange }: FormProps<'trigger.action'>) {
  return <>
    <ManyField label="Apps" empty="Any app" options={appChoices} value={settings.apps} onChange={(apps) => onChange({ ...settings, apps: apps as typeof settings.apps })}/>
    <ManyField label="Kinds of action" empty="Any kind" options={categoryChoices} value={settings.categories}
      description="The same kinds as your capture rules." onChange={(categories) => onChange({ ...settings, categories: categories as typeof settings.categories })}/>
    <ManyField label="Agents" empty="Any agent" options={agentChoices} value={settings.agents} onChange={(agents) => onChange({ ...settings, agents: agents as typeof settings.agents })}/>
  </>;
}

function WriteFailedForm({ settings, onChange }: FormProps<'trigger.write_failed'>) {
  return <ManyField label="Apps" empty="Any app" options={appChoices} value={settings.apps} onChange={(apps) => onChange({ ...settings, apps: apps as typeof settings.apps })}/>;
}

function ClaimFalseForm({ settings, onChange }: FormProps<'trigger.claim_false'>) {
  return <ToggleField label="Also when a claim stops holding" checked={settings.alsoWhenItBreaks}
    description="Runs too when a claim that matched later stops holding, such as a reverted merge."
    onChange={(alsoWhenItBreaks) => onChange({ ...settings, alsoWhenItBreaks })}/>;
}

function ClaimUnsureForm({ settings, onChange, context }: FormProps<'trigger.claim_unsure'>) {
  return <ManyField label="Results" empty="Choose…" options={claimStateChoices(['partly', 'cant_tell'])} value={settings.states} error={context.issues.states}
    onChange={(states) => onChange({ ...settings, states: states as typeof settings.states })}/>;
}

function ScheduleForm({ settings, onChange, context }: FormProps<'trigger.schedule'>) {
  return <>
    <ChoiceField label="How often" value={settings.frequency} onChange={(frequency) => onChange({ ...settings, frequency })}
      options={[{ value: 'daily', label: 'Every day' }, { value: 'weekdays', label: 'Weekdays' }, { value: 'weekly', label: 'Once a week' }]}/>
    {settings.frequency === 'weekly' && <ChoiceField label="Day" value={String(settings.day)} onChange={(day) => onChange({ ...settings, day: Number(day) })}
      options={days.map((label, index) => ({ value: String(index), label }))}/>}
    <ChoiceField label="Time" value={settings.time} onChange={(time) => onChange({ ...settings, time })}
      options={Array.from({ length: 48 }, (_, index) => {
        const value = `${String(Math.floor(index / 2)).padStart(2, '0')}:${index % 2 ? '30' : '00'}`;
        return { value, label: value };
      })}/>
    <ChoiceField label="Time zone" value={settings.timeZone} error={context.issues.timeZone} onChange={(timeZone) => onChange({ ...settings, timeZone })}
      options={timeZones(settings.timeZone || context.timeZone)}/>
  </>;
}

const claimStates = (settings: NodeSettings<'trigger.claim_unsure'>) => labelsOf(claimStateChoices(['partly', 'cant_tell']), settings.states);

export const triggerEntries = {
  'trigger.action': {
    type: 'trigger.action', label: 'Agent action captured', glyph: { icon: 'zap' }, keywords: ['capture', 'new', 'push', 'comment', 'message'],
    description: 'Runs when Claude Code, Cursor or Codex CLI does something Reno records.',
    summary: (settings) => [list(labelsOf(appChoices, settings.apps), 'Any app'), settings.categories.length ? list(labelsOf(categoryChoices, settings.categories), '') : '']
      .filter(Boolean).join(' · '),
    Form: ActionForm,
  },
  'trigger.write_failed': {
    type: 'trigger.write_failed', label: 'A write failed', glyph: { icon: 'bad' }, keywords: ['error', 'failed', 'tool call'],
    description: 'Runs when an agent’s call returns an error, such as a rejected push or a Slack message that didn’t send.',
    summary: (settings) => list(labelsOf(appChoices, settings.apps), 'Any app'),
    Form: WriteFailedForm,
  },
  'trigger.claim_false': {
    type: 'trigger.claim_false', label: 'Claim didn’t match', glyph: { icon: 'bad' }, keywords: ['claim', 'false', 'wrong', 'didn’t match', 'mismatch'],
    description: 'Runs when a claim the agent made didn’t match GitHub, Linear or Sentry when it was sent. Confirmed by a second check first.',
    summary: (settings) => settings.alsoWhenItBreaks ? 'Didn’t match, or no longer holds' : 'Didn’t match when sent',
    Form: ClaimFalseForm,
  },
  'trigger.claim_broke': {
    type: 'trigger.claim_broke', label: 'Claim no longer holds', glyph: { icon: 'attention' }, keywords: ['claim', 'revert', 'broke', 'stopped holding'],
    description: 'Runs when a claim that matched when it was sent stops holding: a revert, CI turning red, an error coming back.',
    summary: () => 'Matched, then stopped holding',
  },
  'trigger.claim_unsure': {
    type: 'trigger.claim_unsure', label: 'Claim couldn’t be fully checked', glyph: { icon: 'help' }, keywords: ['claim', 'can’t tell', 'partly', 'unknown', 'unsure'],
    description: 'Runs when Reno could check a claim only partly, or couldn’t tell at all.',
    summary: (settings) => list(claimStates(settings), 'Choose a result'),
    Form: ClaimUnsureForm,
  },
  'trigger.sentry_returned': {
    type: 'trigger.sentry_returned', label: 'Sentry error came back', glyph: { logo: 'sentry' }, tone: 'trigger', keywords: ['sentry', 'regression', 'error'],
    description: 'Runs when an issue the agent resolved in Sentry gets new events.',
    summary: () => 'After the agent resolved it',
  },
  'trigger.session_ended': {
    type: 'trigger.session_ended', label: 'Session ended', glyph: { icon: 'session' }, keywords: ['session', 'summary', 'done'],
    description: 'Runs when an agent session finishes, a few seconds later so its last actions are in.',
    summary: () => 'Any session',
  },
  'trigger.schedule': {
    type: 'trigger.schedule', label: 'Schedule', glyph: { icon: 'calendar' }, keywords: ['daily', 'weekly', 'digest', 'time'],
    description: 'Runs at a set time: every day, on weekdays or once a week.',
    summary: (settings) => `${settings.frequency === 'daily' ? 'Every day' : settings.frequency === 'weekdays' ? 'Weekdays' : days[settings.day]} at ${settings.time}`,
    Form: ScheduleForm,
  },
} satisfies Pick<Registry, Extract<NodeType, `trigger.${string}`>>;
