import { providers, providerNames, type Action } from '@reno/core';

export const feedPageSize = 24;
export const sessionPageSize = 20;
export const apps = [...providers, 'other'] as const;
export function isApp(value: string): value is Action['app'] {
  return apps.some((app) => app === value);
}
export const appName = (app: Action['app']) => app === 'other' ? 'Other' : providerNames[app];

export const advancedFilters = {
  review: { label: 'Review status', options: [{ value: 'unreviewed', label: 'Unreviewed' }, { value: 'reviewed', label: 'Reviewed' }] },
  result: { label: 'Tool result', options: [{ value: 'ok', label: 'Succeeded' }, { value: 'error', label: 'Failed' }] },
  agent: { label: 'Agent', options: [{ value: 'claude', label: 'Claude Code' }, { value: 'cursor', label: 'Cursor' }] },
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
  };
}

export type AdvancedFilterValues = ReturnType<typeof readAdvancedFilters>;

export function matchesAdvancedFilters(item: Action, filters: AdvancedFilterValues) {
  return (!filters.review || Boolean(item.reviewed) === (filters.review === 'reviewed')) &&
    (!filters.result || item.result === filters.result) &&
    (!filters.agent || (item.agent ?? 'claude') === filters.agent);
}
