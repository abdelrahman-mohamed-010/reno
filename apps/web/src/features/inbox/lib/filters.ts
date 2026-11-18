import { providers, providerNames, type Action } from '@reno/core';

export const feedPageSize = 24;
export const sessionPageSize = 20;
export const apps = [...providers, 'other'] as const;
export function isApp(value: string): value is Action['app'] {
  return apps.some((app) => app === value);
}
export const appName = (app: Action['app']) => app === 'other' ? 'Other' : providerNames[app];
