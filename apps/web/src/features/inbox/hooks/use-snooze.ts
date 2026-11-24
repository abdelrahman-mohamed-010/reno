import { useState } from 'react';
import { useMutation } from 'convex/react';
import { claimNotes, type Action } from '@reno/core';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { timeOf, whenOf } from '@/lib/format';
import { useWorkspace } from '@/lib/workspace';
import type { ActionClaims } from '../lib/claims';

const hour = 60 * 60 * 1000;
const at9 = (date: Date) => { date.setHours(9, 0, 0, 0); return date.getTime(); };
const weekday = (value: number) => new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(value);

/** When a snoozed item comes back, in words: "until Tue 09:00", or "until its checks finish". */
export function snoozeText(snoozed: NonNullable<Action['snoozed']>) {
  return snoozed.untilChecks ? `until its checks finish (by ${whenOf(snoozed.until)} at the latest)` : `until ${whenOf(snoozed.until)}`;
}

/**
 * Snoozing the item shown: out of Needs attention until a time, or until its claim checks finish when some are still
 * running. H opens the menu. `onSnoozed` runs after, such as moving on to the next item.
 */
export function useSnooze(item: Action | undefined, claims: ActionClaims | undefined, onSnoozed?: (item: Action) => void) {
  const { workspaceId, toast } = useWorkspace();
  const snooze = useMutation(api.inbox.snooze.snooze);
  const unsnooze = useMutation(api.inbox.snooze.unsnooze);
  const [open, setOpen] = useState(false);
  const checking = item?.claimNote === claimNotes.checking || Boolean(claims?.some(({ checks }) => checks.some(({ done }) => !done)));

  const now = new Date();
  const tomorrow = at9(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const monday = at9(new Date(now.getFullYear(), now.getMonth(), now.getDate() + ((8 - now.getDay()) % 7 || 7)));
  const options: { id: string; label: string; detail: string; until?: number; untilChecks?: boolean }[] = [
    { id: 'hours', label: 'In 3 hours', detail: timeOf(now.getTime() + 3 * hour), until: now.getTime() + 3 * hour },
    { id: 'tomorrow', label: 'Tomorrow', detail: timeOf(tomorrow), until: tomorrow },
    { id: 'week', label: 'Next week', detail: `${weekday(monday)} ${timeOf(monday)}`, until: monday },
    ...checking ? [{ id: 'checks', label: 'Until its checks finish', detail: 'within 24 hours', untilChecks: true }] : [],
  ];

  async function wake(target: Action, quiet = false) {
    try {
      await unsnooze({ workspaceId, ids: [target.id] });
      if (!quiet) toast('Back in Needs attention');
    } catch (error) { toast(readableError(error)); }
  }

  return {
    open, setOpen, options, snoozed: item?.snoozed,
    async choose(option: (typeof options)[number]) {
      if (!item) return;
      try {
        await snooze({ workspaceId, ids: [item.id], until: option.until, untilChecks: option.untilChecks });
        toast(option.until ? `Snoozed until ${whenOf(option.until)}` : 'Snoozed until its checks finish',
          { label: 'Undo', run: () => void wake(item, true) });
        onSnoozed?.(item);
      } catch (error) { toast(readableError(error)); }
    },
    wake: () => { if (item) void wake(item); },
  };
}
