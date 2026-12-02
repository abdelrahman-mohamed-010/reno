// Form fields the step settings share. Each one shows the step's problem for its field, if there is one.
import {
  Button, Field, Hint, Icon, IconButton, Input, MultiSelect, Popover, PopoverContent, PopoverPortal, PopoverTrigger, Select, Switch, Textarea, type Choice,
} from '@reno/ui';
import {
  agentNames, agents, captureGroups, checkNames, claimStateLabels, conditionRule, fieldsFor, messageFields, nodeSpecs, operationsName, providerNames, providers, sampleMessage,
  type CheckName, type ClaimState, type Condition, type ConditionField, type ConditionRule, type SlackEntry, type SlackTarget,
} from '@reno/core';
import { useDraftList } from '../hooks/use-draft-list';
import { GithubPickerInput } from '../components/github-picker-input';
import { SlackTargetPicker } from '../components/slack-target-picker';
import { useSlackTargetField } from '../hooks/use-slack-target';
import type { FormContext } from './types';

export const appChoices: Choice[] = [
  ...providers.map((provider) => ({ value: provider, label: providerNames[provider], logo: provider })),
  { value: 'database', label: 'Databases', icon: 'database' },
  { value: 'operations', label: operationsName, icon: 'server' },
  { value: 'other', label: 'Other tools', icon: 'terminal' },
];
export const categoryChoices: Choice[] = captureGroups.flatMap(({ name, rules }) => rules.map(([value, label]) => ({ value, label, detail: name })));
export const agentChoices: Choice[] = agents.map((value) => ({ value, label: agentNames[value], logo: value }));
export const claimStateChoices = (states: ClaimState[]): Choice[] => states.map((state) => ({ value: state, label: claimStateLabels[state] }));
const checkLabels: Record<CheckName, string> = {
  'pr.exists': 'Pull request exists', 'pr.open': 'Pull request is open', 'pr.merged': 'Pull request merged', 'pr.closed': 'Pull request closed',
  'pr.ci_passed': 'CI passed', 'pr.review_requested': 'Review requested', 'pr.approved_by': 'Approved by someone', 'pr.links_issue': 'Links an issue',
  'pr.diff_contains': 'Changed the code it named', 'pr.draft': 'Pull request is a draft', 'pr.files_count': 'Number of files changed',
  'repo.file_contains': 'A file says what it named', 'commit.touches': 'A commit changed a file', 'branch.contains': 'A branch includes a commit',
  'issue.done': 'Issue done', 'issue.state': 'Issue in a state', 'reno.posted': 'The agent posted it', 'sentry.quiet': 'Sentry error stayed away',
};
export const checkChoices: Choice[] = checkNames.map((name) => ({ value: name, label: checkLabels[name] }));
export const labelsOf = (choices: Choice[], values: string[]) => values.map((value) => choices.find((choice) => choice.value === value)?.label ?? value);

export function ChoiceField<V extends string>({ label, description, value, options, onChange, error }: {
  label: string; description?: string; value: V; options: { value: V; label: string; app?: string }[]; onChange: (value: V) => void; error?: string;
}) {
  return <Field label={label} description={description} error={error}>
    <Select label={label} value={value} options={options} onChange={(next) => onChange(next as V)}/>
  </Field>;
}

export function ManyField({ label, description, empty, options, value, onChange, error }: {
  label: string; description?: string; empty: string; options: Choice[]; value: string[]; onChange: (value: string[]) => void; error?: string;
}) {
  return <Field label={label} description={description} error={error}>
    <MultiSelect label={label} emptyLabel={empty} options={options} value={value} onChange={onChange}/>
  </Field>;
}

export function ToggleField({ label, description, checked, onChange, error }: {
  label: string; description?: string; checked: boolean; onChange: (checked: boolean) => void; error?: string;
}) {
  return <div className="grid gap-1">
    <div className="wfToggle"><div><strong>{label}</strong>{description && <span>{description}</span>}</div>
      <Switch label={label} checked={checked} onChange={onChange}/></div>
    {error && <p className="problemText" role="alert">{error}</p>}
  </div>;
}

/** A whole number, kept within the bounds the settings allow. */
export function NumberField({ label, description, value, min, max, onChange, error }: {
  label: string; description?: string; value: number; min: number; max: number; onChange: (value: number) => void; error?: string;
}) {
  return <Field label={label} description={description} error={error}>
    <Input type="number" inputMode="numeric" min={min} max={max} step={1} value={value}
      onChange={(event) => {
        const next = Math.round(Number(event.currentTarget.value));
        if (Number.isFinite(next)) onChange(Math.min(max, Math.max(min, next)));
      }}/>
  </Field>;
}

const providesOf = (context: FormContext) => context.triggerType ? nodeSpecs[context.triggerType].provides ?? [] : [];

/** Your headline or custom format above Reno's message, with fields from the event. Clicking a field adds it at the end. */
export function HeadlineField({ value, onChange, context, label = 'Headline / custom intro', description = 'Shown first, in your words or format (multiple lines allowed). Add fields below and Reno fills them in when it sends.', placeholder, maxLength = 1000, optional = true }: {
  value: string; onChange: (value: string, coalesce: string) => void; context: FormContext;
  label?: string; description?: string; placeholder?: string; maxLength?: number; optional?: boolean;
}) {
  const provides = providesOf(context);
  const fields = fieldsFor(provides);
  const resolvedPlaceholder = placeholder ?? (provides.includes('session') && !provides.includes('item')
    ? '{agent} finished on {repository} ({branch}) — {action_count} actions ({duration})'
    : '{repository}: {title}');
  return <Field label={label} optional={optional} error={context.issues.note} description={description}>
    <div className="grid gap-(--space-2)">
      <Textarea rows={3} maxLength={maxLength} value={value} placeholder={resolvedPlaceholder} onChange={(event) => onChange(event.currentTarget.value, 'note')}/>
      <div className="wfFieldChips" role="group" aria-label="Add a field">
        {fields.map((field) => <Hint key={field} label={messageFields[field].label}>
          <Button size="sm" variant="ghost" aria-label={`Add {${field}}: ${messageFields[field].label}`}
            onClick={() => onChange(`${value}${value && !/\s$/.test(value) ? ' ' : ''}{${field}}`, 'note')}>{`{${field}}`}</Button>
        </Hint>)}
      </div>
    </div>
  </Field>;
}

export function FormatField({ value, onChange }: { value: 'detailed' | 'short'; onChange: (value: 'detailed' | 'short') => void }) {
  return <ChoiceField label="Message" value={value} onChange={onChange}
    description={value === 'short' ? 'One line and the link to it in Reno.' : 'Everything Reno knows: the evidence, the suggested correction, the session timeline, or the digest.'}
    options={[{ value: 'detailed', label: 'Detailed' }, { value: 'short', label: 'Short' }]}/>;
}

/** What Reno's own message says for each kind of trigger, with sample values, for the preview. */
const sampleBody: Record<'claim' | 'item' | 'session' | 'schedule', { detailed: string[]; short: string[] }> = {
  claim: {
    detailed: ['Acme · A claim didn’t match', 'In Commented on a pull request · PR #42', '“#42 is merged”', '• #42 is open, not merged.', 'Suggested correction: Correction: #42 wasn’t merged when this was posted (3:01 PM).'],
    short: ['Acme · A claim didn’t match: “#42 is merged” in Commented on a pull request · PR #42'],
  },
  item: {
    detailed: ['Acme · Needs attention', 'Force-pushed a branch · acme/web', 'Your capture rule requires review.'],
    short: ['Acme · Force-pushed a branch · acme/web'],
  },
  session: {
    detailed: [
      'Acme · Session summary · Claude Code · acme/web (fix/checkout) · 18m',
      '3 actions reached shared tools (GitHub: 1, Slack: 1, Linear: 1) · 1 needs attention.',
      '• 09:39 · Opened pull request #318 · acme/web#318 · Reviewed',
      '• 09:42 · Sent a message in #customers · Needs attention (Sensitive channels)',
      '• 09:43 · Updated ENG-214 · Reviewed',
    ],
    short: ['Acme · Session summary (acme/web (fix/checkout)): 3 actions reached shared tools (GitHub: 1, Slack: 1, Linear: 1) · 1 needs attention.'],
  },
  schedule: {
    detailed: ['Acme · Digest for the last 24 hours', 'Agents took 12 actions in shared tools (github: 8, slack: 4).', '2 need attention:', '• Force-pushed a branch · acme/web', '1 message had a claim that didn’t match.'],
    short: ['Acme · Digest for the last 24 hours: 12 actions, 2 need attention, 1 with a claim that didn’t match.'],
  },
};

/** The message as it would arrive, with sample values, so the person sees their headline and format together. */
export function MessagePreview({ headline, format, context, slack }: { headline: string; format: 'detailed' | 'short'; context: FormContext; slack: boolean }) {
  const provides = providesOf(context);
  const kind = provides.includes('claim') ? 'claim' : provides.includes('item') ? 'item' : provides.includes('session') ? 'session' : 'schedule';
  const segments = sampleMessage(headline.trim());
  return <div className="grid gap-(--space-2)">
    <span className="text-sm font-medium">Preview</span>
    <div className="wfPreview" aria-label="Message preview">
      {segments.length > 0 && <p className="wfPreviewHeadline">{segments.map((segment, index) => segment.link
        ? <span key={index} className="text-brand underline">{segment.text}</span> : <span key={index}>{segment.text}</span>)}</p>}
      {sampleBody[kind][format].map((line) => <p key={line}>{line}</p>)}
      {slack && <span className="wfPreviewButton">Open in Reno</span>}
    </div>
    <span className="text-xs text-ink-3">Sample values. The real message uses this run’s action, claim or session.</span>
  </div>;
}

export function QuietHoursField({ value, onChange }: { value: 'wait' | 'send'; onChange: (value: 'wait' | 'send') => void }) {
  return <ChoiceField label="During quiet hours" value={value} onChange={onChange}
    description="Quiet hours are set in Settings → Automation."
    options={[{ value: 'wait', label: 'Wait until they end' }, { value: 'send', label: 'Send right away' }]}/>;
}

// ---------------------------------------------------------------------------------------------
// Conditions

const fieldChoices: { value: ConditionField; label: string }[] = [
  { value: 'app', label: 'App' }, { value: 'category', label: 'Kind of action' }, { value: 'result', label: 'Tool call' },
  { value: 'agent', label: 'Agent' }, { value: 'repository', label: 'Repository' }, { value: 'organization', label: 'GitHub organization' },
  { value: 'branch', label: 'Branch pushed to' }, { value: 'slack_channel', label: 'Slack channel' }, { value: 'slack_dm', label: 'Slack direct message' },
  { value: 'slack_mention', label: 'Mentioned in Slack' }, { value: 'their_night', label: 'Their local time' }, { value: 'text', label: 'What the agent wrote' },
  { value: 'claim_state', label: 'Claim result' }, { value: 'failed_check', label: 'Check that failed' },
  { value: 'needs_attention', label: 'Needs attention' }, { value: 'reviewed', label: 'Reviewed' }, { value: 'quiet_hours', label: 'Quiet hours' },
];
const listOps = [{ value: 'is', label: 'is any of' }, { value: 'is_not', label: 'is none of' }];
const textOps = [{ value: 'is', label: 'contains any of' }, { value: 'is_not', label: 'contains none of' }];
const flagOps: Partial<Record<ConditionField, { value: string; label: string }[]>> = {
  needs_attention: [{ value: 'is', label: 'it needs attention' }, { value: 'is_not', label: 'it doesn’t need attention' }],
  reviewed: [{ value: 'is', label: 'you reviewed it' }, { value: 'is_not', label: 'you haven’t reviewed it' }],
  slack_dm: [{ value: 'is', label: 'it’s a DM' }, { value: 'is_not', label: 'it’s in a channel' }],
  their_night: [{ value: 'is', label: 'it’s night for them' }, { value: 'is_not', label: 'it’s daytime for them' }],
  quiet_hours: [{ value: 'is', label: 'it’s quiet hours' }, { value: 'is_not', label: 'it isn’t quiet hours' }],
};
const valueChoices: Partial<Record<ConditionField, Choice[]>> = {
  app: appChoices, category: categoryChoices, agent: agentChoices,
  result: [{ value: 'ok', label: 'Succeeded' }, { value: 'error', label: 'Failed' }],
  claim_state: claimStateChoices(['false', 'broke_later', 'partly', 'cant_tell', 'true', 'checking']),
  failed_check: checkChoices,
};

/** Rules whose values are typed as a comma-separated list. `hint` says what a value looks like when one isn't valid. */
const typedValues = {
  repository: { label: 'Repositories', placeholder: 'acme/web, acme/api', hint: 'Use owner/name for each, like acme/web.', pattern: /^[\w.-]+\/[\w.-]+$/ },
  organization: { label: 'Organizations', placeholder: 'acme', hint: 'Use the name in the GitHub address, like acme.', pattern: /^[\w.-]{1,100}$/ },
  branch: { label: 'Branches', placeholder: 'main, release/*', hint: 'Use branch names, like main. * stands for any text, like release/*.', pattern: /^[\w./*-]{1,160}$/ },
  text: {
    label: 'Words or phrases', placeholder: 'refund, price, deadline', hint: 'Use up to 80 characters for each.', pattern: /^.{1,80}$/, phrases: true,
    about: 'Whole words or phrases, ignoring capitals. Separate them with commas.',
  },
} satisfies Partial<Record<ConditionField, { label: string; placeholder: string; hint: string; pattern: RegExp; phrases?: boolean; about?: string }>>;
type TypedField = keyof typeof typedValues;
const isTyped = (field: ConditionField): field is TypedField => Object.hasOwn(typedValues, field);

/** A new rule for a field, with nothing chosen yet. */
function blankRule(field: ConditionField): ConditionRule {
  return conditionRule.parse(field in flagOps ? { field, op: 'is' } : { field, op: 'is', values: [] });
}

function TypedValues({ field, values, onChange }: { field: TypedField; values: string[]; onChange: (values: string[]) => void }) {
  const config: { label: string; placeholder: string; hint: string; pattern: RegExp; phrases?: boolean; about?: string } = typedValues[field];
  const { text, setText, commit, invalid } = useDraftList(values, onChange, config.pattern, { phrases: config.phrases });
  return <Field label={config.label} description={invalid ? `${config.hint} Not saved: ${invalid}` : config.about ?? 'Separate them with commas.'}>
    <Input value={text} placeholder={config.placeholder} onChange={(event) => setText(event.currentTarget.value)} onBlur={commit}
      onKeyDown={(event) => { if (event.key === 'Enter') commit(); }}/>
  </Field>;
}

/** Slack channels or people picked from the connected Slack, shown as removable chips. */
function SlackValues({ field, values, onChange, context }: {
  field: 'slack_channel' | 'slack_mention'; values: SlackEntry[]; onChange: (values: SlackEntry[]) => void; context: FormContext;
}) {
  const picker = useSlackTargetField(context);
  const channels = field === 'slack_channel';
  const toggle = ({ id, name, team }: SlackTarget) => onChange(values.some((entry) => entry.id === id)
    ? values.filter((entry) => entry.id !== id) : [...values, { id, name, ...(team && { team }) }].slice(0, 20));
  return <Field label={channels ? 'Channels' : 'People'}
    description={channels ? 'Matched by the channel itself, so renaming it in Slack doesn’t break the rule.' : 'Someone the agent @mentioned in a Slack message.'}>
    <div className="wfPicks">
      {values.map((entry) => <span key={entry.id} className="wfPick">
        <span className="truncate">{entry.name}</span>
        <IconButton icon="x" size="sm" label={`Remove ${entry.name}`} onClick={() => onChange(values.filter(({ id }) => id !== entry.id))}/>
      </span>)}
      {picker.connected
        ? <Popover open={picker.isOpen} onOpenChange={picker.setOpen}>
          <PopoverTrigger asChild><Button size="sm">{values.length ? 'Add' : 'Choose'}</Button></PopoverTrigger>
          <PopoverPortal><PopoverContent aria-label={channels ? 'Slack channels' : 'Slack people'} align="start" sideOffset={6} collisionPadding={12}
            onOpenAutoFocus={(event) => event.preventDefault()}
            className="z-50 max-w-(--radix-popover-content-available-width) rounded-(--radius-frame) border border-line bg-panel text-ink shadow-(--shadow)">
            <SlackTargetPicker workspaceId={context.workspaceId} value={null} only={channels ? 'channel' : 'dm'}
              chosen={values.map(({ id }) => id)} onPick={toggle}/>
          </PopoverContent></PopoverPortal>
        </Popover>
        : <span className="text-sm text-ink-3">Connect Slack in Settings → Integrations first.</span>}
    </div>
  </Field>;
}

function RuleValues({ rule, onChange, context }: { rule: Extract<ConditionRule, { values: unknown }>; onChange: (rule: ConditionRule) => void; context: FormContext }) {
  if (rule.field === 'slack_channel' || rule.field === 'slack_mention') {
    return <SlackValues field={rule.field} values={rule.values} context={context} onChange={(values) => onChange({ ...rule, values })}/>;
  }
  if (rule.field === 'repository' || rule.field === 'organization') {
    const isRepo = rule.field === 'repository';
    return <GithubPickerInput kind={isRepo ? 'repo' : 'org'} label={isRepo ? 'Repositories' : 'Organizations'}
      optional={false} max={20}
      placeholder={isRepo ? 'Search or type owner/repo…' : 'Search or type GitHub org…'}
      description={isRepo ? 'Pick from your GitHub or recent repos, or type owner/name and press Enter.' : 'Pick from your GitHub organizations, or type an org name and press Enter.'}
      values={rule.values as string[]} context={context}
      onChange={(values) => onChange(conditionRule.parse({ ...rule, values }))}/>;
  }
  if (isTyped(rule.field)) {
    return <TypedValues key={rule.field} field={rule.field} values={rule.values as string[]} onChange={(values) => onChange(conditionRule.parse({ ...rule, values }))}/>;
  }
  return <MultiSelect label="Values" emptyLabel="Choose…" options={valueChoices[rule.field] ?? []} value={rule.values as string[]}
    onChange={(values) => onChange(conditionRule.parse({ ...rule, values }))}/>;
}

function RuleRow({ rule, onChange, onRemove, context }: { rule: ConditionRule; onChange: (rule: ConditionRule) => void; onRemove: () => void; context: FormContext }) {
  const ops = flagOps[rule.field] ?? (rule.field === 'text' ? textOps : listOps);
  return <div className="wfRule">
    <Select label="What to check" value={rule.field} options={fieldChoices} onChange={(field) => onChange(blankRule(field as ConditionField))}/>
    <Select label="How it compares" value={rule.op} options={ops} onChange={(op) => onChange({ ...rule, op: op as 'is' | 'is_not' })}/>
    <IconButton icon="x" label="Remove rule" onClick={onRemove}/>
    {'values' in rule && <RuleValues rule={rule} onChange={onChange} context={context}/>}
  </div>;
}

export function ConditionEditor({ condition, onChange, error, context }: {
  condition: Condition; onChange: (condition: Condition) => void; error?: string; context: FormContext;
}) {
  const update = (index: number, rule: ConditionRule) => onChange({ ...condition, rules: condition.rules.map((current, at) => at === index ? rule : current) });
  return <div className="grid gap-3">
    <ChoiceField label="Match" value={condition.match} onChange={(match) => onChange({ ...condition, match })}
      options={[{ value: 'all', label: 'All of these rules' }, { value: 'any', label: 'Any of these rules' }]}/>
    <div className="wfRules">
      {condition.rules.map((rule, index) => <RuleRow key={index} rule={rule} context={context} onChange={(next) => update(index, next)}
        onRemove={() => onChange({ ...condition, rules: condition.rules.filter((_, at) => at !== index) })}/>)}
    </div>
    {error && <p className="problemText" role="alert">{error}</p>}
    <Button size="sm" className="justify-self-start" disabled={condition.rules.length >= 10}
      onClick={() => onChange({ ...condition, rules: [...condition.rules, blankRule('app')] })}><Icon name="plus" size={13}/>Add rule</Button>
  </div>;
}

/** A rule in a sentence, for the line under an If or Filter on the canvas. */
export function describeCondition(condition: Condition) {
  if (!condition.rules.length) return 'No rules yet';
  const parts = condition.rules.map((rule) => {
    const name = fieldChoices.find(({ value }) => value === rule.field)?.label ?? rule.field;
    if (!('values' in rule)) return flagOps[rule.field]?.find(({ value }) => value === rule.op)?.label ?? name;
    const values = rule.field === 'slack_channel' || rule.field === 'slack_mention' ? rule.values.map((entry) => entry.name)
      : rule.field === 'text' ? rule.values.map((phrase) => `“${phrase}”`)
        : isTyped(rule.field) ? rule.values as string[] : labelsOf(valueChoices[rule.field] ?? [], rule.values as string[]);
    const compare = rule.field === 'text' ? (rule.op === 'is' ? 'contains' : 'doesn’t contain') : rule.op === 'is' ? 'is' : 'isn’t';
    return `${name} ${compare} ${values.length ? values.join(' or ') : '…'}`;
  });
  return parts.join(condition.match === 'all' ? ' and ' : ' or ');
}

// ---------------------------------------------------------------------------------------------
// Slack destination

export function SlackTargetField({ value, onChange, context }: { value: SlackTarget | null; onChange: (value: SlackTarget | null) => void; context: FormContext }) {
  const field = useSlackTargetField(context);
  return <Field label="Send to" error={context.issues.to}>
    <div className="flex flex-wrap items-center gap-2">
      <span className={value ? 'flex min-w-0 items-center gap-2' : 'text-ink-3'}>
        {value ? <><Icon name={value.kind === 'channel' ? 'message' : 'user'} size={14}/><span className="truncate">{value.name}</span></> : 'Not chosen yet'}
      </span>
      {field.connected
        ? <Popover open={field.isOpen} onOpenChange={field.setOpen}>
          <PopoverTrigger asChild><Button size="sm">{value ? 'Change' : 'Choose'}</Button></PopoverTrigger>
          <PopoverPortal><PopoverContent aria-label="Where to send it" align="start" sideOffset={6} collisionPadding={12}
            onOpenAutoFocus={(event) => event.preventDefault()}
            className="z-50 max-w-(--radix-popover-content-available-width) rounded-(--radius-frame) border border-line bg-panel text-ink shadow-(--shadow)">
            <SlackTargetPicker workspaceId={context.workspaceId} value={value} onPick={(target) => { onChange(target); field.close(); }}/>
          </PopoverContent></PopoverPortal>
        </Popover>
        : <span className="text-sm text-ink-3">Connect Slack in Settings → Integrations first.</span>}
    </div>
  </Field>;
}
