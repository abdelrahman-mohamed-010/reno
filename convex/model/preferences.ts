import type { Doc } from '../_generated/dataModel';
import { defaultPreferences, type Preferences } from '../../packages/core/index';

/** A person's stored choices over the defaults. */
export function preferencesOf(row: Doc<'preferences'> | null): Preferences {
  const { timeFormat, dateFormat, weekStart, startPage, afterReview, shortcuts, groupBy, density } = row ?? {};
  const chosen = Object.entries({ timeFormat, dateFormat, weekStart, startPage, afterReview, shortcuts, groupBy, density }).filter(([, value]) => value !== undefined);
  return { ...defaultPreferences, ...Object.fromEntries(chosen) };
}
