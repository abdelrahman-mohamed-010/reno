import type { Doc } from '../_generated/dataModel';
import { defaultPreferences, type Preferences } from '../../packages/core/index';
import { preferences } from '../validators';

/** A person's stored choices over the defaults. The validator lists them, so a new preference can't be left out. */
export function preferencesOf(row: Doc<'preferences'> | null): Preferences {
  const chosen = Object.keys(preferences).flatMap((key) => {
    const value = row?.[key as keyof typeof preferences];
    return value === undefined ? [] : [[key, value]];
  });
  return { ...defaultPreferences, ...Object.fromEntries(chosen) };
}
