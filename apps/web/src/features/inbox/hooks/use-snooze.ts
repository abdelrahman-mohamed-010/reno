import { useState } from 'react';
import { useMutation } from 'convex/react';
import { claimNotes, snoozeLimit, type Action } from '@reno/core';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { timeOf, weekStartsOn, whenOf } from '@/lib/format';
import { useWorkspace } from '@/lib/workspace';
import type { ActionClaims } from '../lib/claims';

const hour = 60 * 60 * 1000;
const at9 = (date: Date) => { date.setHours(9, 0, 0, 0); return date.getTime(); };
const weekday = (value: number) => new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(value);

export type SnoozeOption = {
  id: string;
  label: string;
  detail: string;
  until?: number;
  untilChecks?: boolean;
  disabled?: boolean;
};

/** Computes quick snooze presets (1h, 3h, Tomorrow 9am, Next week, and optionally Until checks finish). */
export function buildSnoozeOptions({ earliestAt, checking = false }: { earliestAt?: number; checking?: boolean } = {}): SnoozeOption[] {
  const now = new Date();
  const oneHour = now.getTime() + hour;
  const threeHours = now.getTime() + 3 * hour;
  const tomorrow = at9(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  // The first day of next week, never tomorrow.
  const ahead = ((weekStartsOn() ?? 1) - now.getDay() + 7) % 7 || 7;
  const nextWeek = at9(new Date(now.getFullYear(), now.getMonth(), now.getDate() + (ahead === 1 ? 8 : ahead)));
  const limit = earliestAt !== undefined ? snoozeLimit(earliestAt) : Infinity;

  const base: SnoozeOption[] = [
    { id: '1h', label: 'In 1 hour', detail: timeOf(oneHour), until: oneHour },
    { id: '3h', label: 'In 3 hours', detail: timeOf(threeHours), until: threeHours },
    { id: 'tomorrow', label: 'Tomorrow', detail: timeOf(tomorrow), until: tomorrow },
    { id: 'week', label: 'Next week', detail: `${weekday(nextWeek)} ${timeOf(nextWeek)}`, until: nextWeek },
    ...(checking ? [{ id: 'checks', label: 'Until its checks finish', detail: 'within 24 hours', untilChecks: true }] : []),
  ];
  return base.map((option) => option.until && option.until > limit ? { ...option, detail: 'Deleted before then', disabled: true } : option);
}

/** When a snoozed item comes back, in words: "until Tue 09:00", or "until its checks finish". */
export function snoozeText(snoozed: NonNullable<Action['snoozed']>) {
  return snoozed.untilChecks ? `until its checks finish (by ${whenOf(snoozed.until)} at the latest)` : `until ${whenOf(snoozed.until)}`;
}

/**
 * Snoozing the item shown: out of Needs attention until a time, or until its claim checks finish when some are still
 * running. H opens the menu. `onSnoozed` runs after, such as moving on to the next item; what it returns runs on Undo.
 */
export function useSnooze(item: Action | undefined, claims: ActionClaims | undefined, onSnoozed?: (item: Action) => (() => void) | undefined) {
  const { workspaceId, toast } = useWorkspace();
  const snooze = useMutation(api.inbox.snooze.snooze);
  const unsnooze = useMutation(api.inbox.snooze.unsnooze);
  const [open, setOpen] = useState(false);
  const checking = item?.claimNote === claimNotes.checking || item?.claimState === 'checking'
    || Boolean(claims?.some(({ checks }) => checks.some(({ done }) => !done)));

  const options = buildSnoozeOptions({ earliestAt: item?.at, checking });

  async function wake(target: Action, quiet = false) {
    try {
      await unsnooze({ workspaceId, ids: [target.id] });
      if (!quiet) toast('Back in Needs attention');
      return true;
    } catch (error) { toast(readableError(error)); return false; }
  }

  return {
    open, setOpen, options, snoozed: item?.snoozed,
    async choose(option: SnoozeOption) {
      if (!item) return;
      try {
        await snooze({ workspaceId, ids: [item.id], until: option.until, untilChecks: option.untilChecks });
        const back = onSnoozed?.(item);
        toast(option.until ? `Snoozed until ${whenOf(option.until)}` : 'Snoozed until its checks finish',
          { label: 'Undo', run: () => void wake(item, true).then((done) => { if (done) back?.(); }) });
      } catch (error) { toast(readableError(error)); }
    },
    wake: () => { if (item) void wake(item); },
  };
}
