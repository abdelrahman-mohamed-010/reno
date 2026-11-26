import { agentNames, agents, operationsName, providers, providerNames, type Action } from '@reno/core';
import { dateOf } from '@/lib/format';

export const feedPageSize = 24;
export const sessionPageSize = 20;
export const apps = [...providers, 'database', 'operations', 'other'] as const;
export function isApp(value: string): value is Action['app'] {
  return apps.some((app) => app === value);
}
export const appName = (app: Action['app']) => app === 'other' ? 'Other' : app === 'database' ? 'Databases' : app === 'operations' ? operationsName : providerNames[app];

export const advancedFilters = {
  review: { label: 'Review status', options: [{ value: 'unreviewed', label: 'Unreviewed' }, { value: 'reviewed', label: 'Reviewed' }] },
  result: { label: 'Tool result', options: [{ value: 'ok', label: 'Succeeded' }, { value: 'error', label: 'Failed' }] },
  agent: { label: 'Agent', options: agents.map((value) => ({ value, label: agentNames[value] })) },
  claims: { label: 'Claims', options: [
    { value: 'false', label: 'Didn’t match' }, { value: 'partly', label: 'Partly matches' }, { value: 'cant_tell', label: 'Can’t tell' },
    { value: 'true', label: 'Matches' }, { value: 'any', label: 'Has claims' },
  ] },
  note: { label: 'Note', options: [{ value: 'with', label: 'Has a note' }] },
  snooze: { label: 'Snooze', options: [{ value: 'only', label: 'Snoozed' }] },
} as const;
export type AdvancedFilterKey = keyof typeof advancedFilters;
export const advancedFilterKeys = Object.keys(advancedFilters) as AdvancedFilterKey[];

function filterValue<Value extends string>(query: URLSearchParams, key: AdvancedFilterKey, options: readonly { value: Value }[]) {
  return options.find(({ value }) => value === query.get(key))?.value;
}

export function readAdvancedFilters(query: URLSearchParams) {
  return {
    review: filterValue(query, 'review', advancedFilters.review.options),
    result: filterValue(query, 'result', advancedFilters.result.options),
    agent: filterValue(query, 'agent', advancedFilters.agent.options),
    claims: filterValue(query, 'claims', advancedFilters.claims.options),
    note: filterValue(query, 'note', advancedFilters.note.options),
    snooze: filterValue(query, 'snooze', advancedFilters.snooze.options),
  };
}

export type AdvancedFilterValues = ReturnType<typeof readAdvancedFilters>;

export function matchesAdvancedFilters(item: Action, filters: AdvancedFilterValues) {
  return (!filters.review || Boolean(item.reviewed) === (filters.review === 'reviewed')) &&
    (!filters.result || item.result === filters.result) &&
    (!filters.agent || (item.agent ?? 'claude') === filters.agent) &&
    (!filters.claims || claimMatches(item.claimState, filters.claims)) &&
    (!filters.note || Boolean(item.note)) &&
    (!filters.snooze || Boolean(item.snoozed));
}

/** "Didn’t match" includes claims that stopped holding later, as in the claim chips. */
export function claimMatches(state: Action['claimState'], filter: AdvancedFilterValues['claims']) {
  if (!filter) return true;
  if (filter === 'any') return Boolean(state);
  return filter === 'false' ? state === 'false' || state === 'broke_later' : state === filter;
}

// Dates. A preset stays relative ("Last 7 days" is always the last 7 days); a custom range is two calendar days.
export const datePresets = [
  { value: 'today', label: 'Today' }, { value: 'yesterday', label: 'Yesterday' }, { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' }, { value: 'month', label: 'This month' },
] as const;
export type DatePreset = typeof datePresets[number]['value'];
export type DateFilterValue = { preset: DatePreset } | { from: string; to: string };
export const dateFilterKeys = ['when', 'from', 'to'] as const;

const day = /^\d{4}-\d{2}-\d{2}$/;
const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const addDays = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
export const dayKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
export const dayFromKey = (key: string) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); };

export function readDateFilter(query: URLSearchParams): DateFilterValue | undefined {
  const preset = datePresets.find(({ value }) => value === query.get('when'))?.value;
  if (preset) return { preset };
  const from = query.get('from') ?? '';
  const to = query.get('to') ?? from;
  if (!day.test(from) || !day.test(to)) return undefined;
  return from <= to ? { from, to } : { from: to, to: from };
}

/** The filter as a time range in the viewer's own time zone: from the start of the first day to the start of the day after the last. */
export function dateRange(value: DateFilterValue | undefined, now = new Date()): { after: number; before: number } | undefined {
  if (!value) return undefined;
  const today = startOfDay(now);
  const span = (start: Date, endExclusive: Date) => ({ after: start.getTime(), before: endExclusive.getTime() });
  if ('from' in value) return span(dayFromKey(value.from), addDays(dayFromKey(value.to), 1));
  switch (value.preset) {
    case 'today': return span(today, addDays(today, 1));
    case 'yesterday': return span(addDays(today, -1), today);
    case '7d': return span(addDays(today, -6), addDays(today, 1));
    case '30d': return span(addDays(today, -29), addDays(today, 1));
    case 'month': return span(new Date(today.getFullYear(), today.getMonth(), 1), addDays(today, 1));
  }
}

const shortDate = (key: string) => dateOf(dayFromKey(key).getTime());
export function dateLabel(value: DateFilterValue) {
  if ('preset' in value) return datePresets.find(({ value: preset }) => preset === value.preset)!.label;
  return value.from === value.to ? shortDate(value.from) : `${shortDate(value.from)} – ${shortDate(value.to)}`;
}

const optionLabel = <K extends AdvancedFilterKey>(key: K, value?: string) =>
  (advancedFilters[key].options as readonly { value: string; label: string }[]).find((option) => option.value === value)?.label;

// What a view of claims is called, by its claim filter.
const claimSubjects = { false: 'Claims that didn’t match', partly: 'Claims that partly match', cant_tell: 'Claims Reno can’t tell', true: 'Claims that match' } as const;

/** A name for a view of these filters, to start from: "Claims that didn’t match in Slack · Last 7 days". */
export function viewName({ attention, apps: chosen, sessions, search, advanced, date }: {
  attention: boolean; apps: Action['app'][]; sessions: string[]; search: string; advanced: AdvancedFilterValues; date?: DateFilterValue;
}) {
  const subject = advanced.claims && advanced.claims !== 'any' ? claimSubjects[advanced.claims]
    : advanced.result === 'error' ? 'Failed writes'
      : advanced.snooze ? 'Snoozed' : advanced.note ? 'Noted actions' : attention ? 'Needs attention' : 'Actions';
  const extras = [
    advanced.review && optionLabel('review', advanced.review)?.toLowerCase(),
    advanced.agent && `by ${optionLabel('agent', advanced.agent)}`,
    chosen.length > 0 && `in ${chosen.map(appName).join(' and ')}`,
    sessions.length > 0 && `from ${sessions.length === 1 ? 'one session' : `${sessions.length} sessions`}`,
    search && `matching “${search}”`,
  ].filter(Boolean).join(' ');
  return [`${subject}${extras ? ` ${extras}` : ''}`, date && dateLabel(date)].filter(Boolean).join(' · ').slice(0, 48);
}
