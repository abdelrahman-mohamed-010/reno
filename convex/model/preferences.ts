import type { QueryCtx } from '../_generated/server';
import type { Doc } from '../_generated/dataModel';
import { defaultPreferences, isTimeZone, type Preferences, type ReaderTime } from '../../packages/core/index';
import { preferences } from '../validators';
import type { WorkspaceScope } from './auth';
import { loadSettings } from './settings';

/** A person's stored choices over the defaults. The validator lists them, so a new preference can't be left out. */
export function preferencesOf(row: Doc<'preferences'> | null): Preferences {
  const chosen = Object.keys(preferences).flatMap((key) => {
    const value = row?.[key as keyof typeof preferences];
    return value === undefined ? [] : [[key, value]];
  });
  return { ...defaultPreferences, ...Object.fromEntries(chosen) };
}

/** A time zone the runtime knows, or undefined. */
export const knownTimeZone = (value?: string) => value && value.length <= 64 && isTimeZone(value) ? value : undefined;

/**
 * How times read for this person in text Reno writes: their clock (12- or 24-hour, from their preferences), and a time
 * zone when Reno knows one: the browser's (`timeZone`), else the workspace's (set with quiet hours). Without a zone the
 * caller leaves the time out, or names UTC.
 */
export async function readerTime(ctx: QueryCtx, scope: WorkspaceScope, timeZone?: string): Promise<ReaderTime> {
  const [row, settings] = await Promise.all([
    ctx.db.query('preferences').withIndex('by_user', (q) => q.eq('userId', scope.userId)).unique(),
    loadSettings(ctx, scope),
  ]);
  const { timeFormat } = preferencesOf(row);
  return {
    timeZone: knownTimeZone(timeZone) ?? knownTimeZone(settings.timeZone),
    hour12: timeFormat === '12h' ? true : timeFormat === '24h' ? false : undefined,
  };
}
