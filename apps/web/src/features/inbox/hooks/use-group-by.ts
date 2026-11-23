import { useState } from 'react';
import { isGroupBy, type GroupBy } from '../lib/grouping';

const storageKey = 'reno.inbox.groupBy';

function stored(): GroupBy {
  try {
    const value = localStorage.getItem(storageKey);
    return isGroupBy(value) ? value : 'day';
  } catch {
    return 'day';
  }
}

/** How the inbox is grouped (day, session or repository), remembered in this browser. */
export function useGroupBy() {
  const [groupBy, setGroupBy] = useState<GroupBy>(stored);
  return [groupBy, (next: GroupBy) => {
    setGroupBy(next);
    try { localStorage.setItem(storageKey, next); } catch { /* Private windows can refuse storage; the choice still applies now. */ }
  }] as const;
}
