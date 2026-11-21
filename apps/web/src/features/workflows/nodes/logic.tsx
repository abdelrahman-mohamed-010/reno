import { Field, Input } from '@reno/ui';
import type { NodeType } from '@reno/core';
import { ChoiceField, ConditionEditor, describeCondition, NumberField } from './fields';
import type { FormProps, Registry } from './types';

function IfForm({ settings, onChange, context }: FormProps<'logic.if'>) {
  return <ConditionEditor condition={settings.condition} error={context.issues.condition} context={context} onChange={(condition) => onChange({ ...settings, condition })}/>;
}
function FilterForm({ settings, onChange, context }: FormProps<'logic.filter'>) {
  return <ConditionEditor condition={settings.condition} error={context.issues.condition} context={context} onChange={(condition) => onChange({ ...settings, condition })}/>;
}

function WaitForm({ settings, onChange, context }: FormProps<'logic.wait'>) {
  return <div className="wfFieldRow">
    <NumberField label="Wait" value={settings.amount} min={1} max={10_080} error={context.issues.amount}
      onChange={(amount) => onChange({ ...settings, amount }, 'amount')}/>
    <ChoiceField label="Unit" value={settings.unit} onChange={(unit) => onChange({ ...settings, unit })}
      options={[{ value: 'minutes', label: 'Minutes' }, { value: 'hours', label: 'Hours' }, { value: 'days', label: 'Days' }]}/>
  </div>;
}

const perChoices = [
  { value: 'repository', label: 'Repository' }, { value: 'app', label: 'App' }, { value: 'item', label: 'Item' }, { value: 'workflow', label: 'This workflow' },
] as const;

function OnceForm({ settings, onChange, context }: FormProps<'logic.once'>) {
  return <>
    <ChoiceField label="Once per" value={settings.per} error={context.issues.per} onChange={(per) => onChange({ ...settings, per })}
      description="Runs for the same one within the window take “Again”." options={[...perChoices]}/>
    <div className="wfFieldRow">
      <NumberField label="Within" value={settings.amount} min={1} max={10_080} error={context.issues.amount}
        onChange={(amount) => onChange({ ...settings, amount }, 'amount')}/>
      <ChoiceField label="Unit" value={settings.unit} onChange={(unit) => onChange({ ...settings, unit })}
        options={[{ value: 'minutes', label: 'Minutes' }, { value: 'hours', label: 'Hours' }, { value: 'days', label: 'Days' }]}/>
    </div>
  </>;
}

function ApprovalForm({ settings, onChange, context }: FormProps<'logic.approval'>) {
  return <>
    <Field label="Question" optional description="Shown with Approve and Decline. Leave it empty to ask “Go ahead with this workflow?”.">
      <Input value={settings.question} maxLength={200} placeholder="Delete this comment?"
        onChange={(event) => onChange({ ...settings, question: event.currentTarget.value }, 'question')}/>
    </Field>
    <NumberField label="Wait for an answer (hours)" description="Then the run takes “No answer”. Up to 7 days (168 hours)." value={settings.hours}
      min={1} max={168} error={context.issues.hours} onChange={(hours) => onChange({ ...settings, hours }, 'hours')}/>
  </>;
}

function StopForm({ settings, onChange }: FormProps<'logic.stop'>) {
  return <>
    <ChoiceField label="What stops" value={settings.scope} onChange={(scope) => onChange({ ...settings, scope })}
      description={settings.scope === 'run' ? 'Nothing else in this run goes ahead, even on other branches.' : 'Other branches carry on.'}
      options={[{ value: 'branch', label: 'Only this branch' }, { value: 'run', label: 'The whole run' }]}/>
    <Field label="Reason" optional description="Shown in the run history, such as “You kept the comment”.">
      <Input value={settings.reason} maxLength={140} onChange={(event) => onChange({ ...settings, reason: event.currentTarget.value }, 'reason')}/>
    </Field>
  </>;
}

const units = { minutes: 'minute', hours: 'hour', days: 'day' } as const;
const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? '' : 's'}`;
const answerWithin = (hours: number) => hours % 24 === 0 ? plural(hours / 24, 'day') : plural(hours, 'hour');

export const logicEntries = {
  'logic.if': {
    type: 'logic.if', label: 'If', glyph: { icon: 'split' }, keywords: ['condition', 'branch', 'when', 'otherwise'],
    description: 'Goes one way when the rules match, another when they don’t.',
    summary: (settings) => describeCondition(settings.condition),
    Form: IfForm,
  },
  'logic.filter': {
    type: 'logic.filter', label: 'Filter', glyph: { icon: 'filter' }, keywords: ['only', 'condition', 'continue'],
    description: 'Continues only when the rules match. Otherwise this branch ends here; other branches carry on.',
    summary: (settings) => describeCondition(settings.condition),
    Form: FilterForm,
  },
  'logic.wait': {
    type: 'logic.wait', label: 'Wait', glyph: { icon: 'wait' }, keywords: ['delay', 'later', 'sleep', 'pause'],
    description: 'Pauses this branch, from a minute up to seven days.',
    summary: ({ amount, unit }) => plural(amount, units[unit]),
    notes: () => [{ tone: 'info', text: 'Only the steps after it wait. Other branches carry on meanwhile.' }],
    Form: WaitForm,
  },
  'logic.once': {
    type: 'logic.once', label: 'Only once per…', glyph: { icon: 'clock' },
    keywords: ['throttle', 'limit', 'dedupe', 'duplicate', 'noise', 'rate', 'once', 'cooldown'],
    description: 'Lets the first run through and sends repeats down “Again”, so a burst sends one alert, not ten.',
    summary: ({ per, amount, unit }) => `Per ${perChoices.find(({ value }) => value === per)!.label.toLowerCase()}, once ${amount === 1 ? `a${unit === 'hours' ? 'n' : ''} ${units[unit]}` : `every ${plural(amount, units[unit])}`}`,
    notes: () => [{ tone: 'info', text: 'Leave “Again” unconnected to drop repeats, or connect it to collect them somewhere quieter, such as Mark item.' }],
    Form: OnceForm,
  },
  'logic.approval': {
    type: 'logic.approval', label: 'Ask me first', glyph: { icon: 'approval' },
    keywords: ['approve', 'approval', 'confirm', 'human', 'review', 'decline', 'permission', 'ask'],
    description: 'Waits for you to approve or decline in Reno, then continues on Approved, Declined or No answer.',
    summary: ({ question, hours }) => question.trim() ? `“${question.trim()}”` : `Answer within ${answerWithin(hours)}`,
    notes: () => [
      { tone: 'info', title: 'Where you answer', text: 'On the item’s card, on the Workflows page, or in the run. Reno doesn’t send the question itself: put a Slack message or an email before this step so you hear about it.' },
      { tone: 'info', text: 'A step that deletes or posts after “Approved” needs no other opt-in: you confirm it each time.' },
    ],
    Form: ApprovalForm,
  },
  'logic.stop': {
    type: 'logic.stop', label: 'Stop', glyph: { icon: 'stop' }, keywords: ['end', 'halt', 'finish', 'do nothing', 'cancel', 'exit'],
    description: 'Ends this branch on purpose, or the whole run, including steps still waiting on other branches.',
    summary: (settings) => settings.scope === 'run' ? 'Stops the whole run' : 'Ends this branch',
    notes: (settings) => settings.scope === 'run'
      ? [{ tone: 'warn', text: 'Waits, messages held for quiet hours, changes in their cancel window and questions on other branches won’t happen.' }]
      : [{ tone: 'info', text: 'A branch also ends where nothing follows it. Stop makes the end deliberate, and says why in the run history.' }],
    Form: StopForm,
  },
} satisfies Pick<Registry, Extract<NodeType, `logic.${string}`>>;
