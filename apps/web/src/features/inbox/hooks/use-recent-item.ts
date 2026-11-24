import { useEffect } from 'react';
import { displayTitle, serviceOf, type Action } from '@reno/core';
import { rememberItem } from '@/lib/recent-items';
import { useWorkspace } from '@/lib/workspace';

// Long enough to have read it, so skimming with J and K doesn't fill Recent.
const dwell = 1500;

/** An item you stop on shows under Recent in the command menu. */
export function useRecentItem(item?: Action) {
  const { workspaceId } = useWorkspace();
  const recent = item && { id: item.id, title: displayTitle(item), service: serviceOf(item), at: item.at };
  useEffect(() => {
    if (!recent) return;
    const timer = window.setTimeout(() => rememberItem(workspaceId, recent), dwell);
    return () => window.clearTimeout(timer);
  }, [workspaceId, recent?.id, recent?.title]);
}
