import { usePreferences } from '@/hooks/use-preferences';
import type { GroupBy } from '../lib/grouping';

/** How the inbox is grouped (day, session or repository): one of the person's preferences, so it follows them. */
export function useGroupBy() {
  const { preferences, update } = usePreferences();
  return [preferences.groupBy, (groupBy: GroupBy) => update({ groupBy })] as const;
}
