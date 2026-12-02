// Time in a person's time zone: quiet hours and scheduled runs. Daylight saving is handled by Intl.
import { z } from 'zod';
import type { nodeSettings } from './nodes';

const minute = 60_000;
const day = 24 * 60 * minute;

export const isTimeZone = (value: string) => {
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }).format(); return true; }
  catch { return false; }
};

type Local = { year: number; month: number; day: number; hour: number; minute: number; weekday: number };
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** The wall-clock time at `at` in `timeZone`. */
export function localTime(at: number, timeZone: string): Local {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short',
  }).formatToParts(new Date(at)).map(({ type, value }) => [type, value]));
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour) % 24, minute: Number(parts.minute), weekday: weekdays.indexOf(parts.weekday),
  };
}

/** The instant a wall-clock time happens in `timeZone`. A time skipped by daylight saving moves forward. */
export function zonedInstant({ year, month, day: date, hour, minute: mins }: Omit<Local, 'weekday'>, timeZone: string) {
  const wall = Date.UTC(year, month - 1, date, hour, mins);
  const offset = (at: number) => {
    const local = localTime(at, timeZone);
    return Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute) - Math.floor(at / minute) * minute;
  };
  const first = wall - offset(wall);
  const second = wall - offset(first);
  const local = localTime(second, timeZone);
  // In a daylight saving gap neither guess shows the wanted time; the later one is the time moved forward.
  return local.hour === hour && local.minute === mins ? second : Math.max(first, second);
}

const clockMinutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));

type QuietSettings = { quietStart: string; quietEnd: string; quietHoursEnabled?: boolean; timeZone?: string };

/** Whether it is quiet hours now, and when they end. */
export function quietHours(settings: QuietSettings, now: number): { quiet: false } | { quiet: true; endsAt: number } {
  const { quietStart, quietEnd, quietHoursEnabled } = settings;
  if (quietHoursEnabled === false || !quietStart || !quietEnd || quietStart === quietEnd) return { quiet: false };
  const timeZone = settings.timeZone && isTimeZone(settings.timeZone) ? settings.timeZone : 'UTC';
  const local = localTime(now, timeZone);
  const current = local.hour * 60 + local.minute;
  const [start, end] = [clockMinutes(quietStart), clockMinutes(quietEnd)];
  const quiet = start < end ? current >= start && current < end : current >= start || current < end;
  if (!quiet) return { quiet: false };
  // The end is today when it is still ahead on the clock, otherwise tomorrow.
  const endDay = current < end ? local : localTime(now + day, timeZone);
  const endsAt = zonedInstant({ ...endDay, hour: Math.floor(end / 60), minute: end % 60 }, timeZone);
  return { quiet: true, endsAt: Math.max(endsAt, now + minute) };
}

export type Schedule = z.output<typeof nodeSettings['trigger.schedule']>;

/** The next time a schedule runs, strictly after `after`. */
export function nextScheduledRun(schedule: Schedule, after: number) {
  const timeZone = isTimeZone(schedule.timeZone) ? schedule.timeZone : 'UTC';
  const wanted = clockMinutes(schedule.time);
  for (let offset = 0; offset <= 8; offset += 1) {
    const local = localTime(after + offset * day, timeZone);
    const runs = schedule.frequency === 'daily' || (schedule.frequency === 'weekdays' ? local.weekday >= 1 && local.weekday <= 5 : local.weekday === schedule.day);
    if (!runs) continue;
    const at = zonedInstant({ ...local, hour: Math.floor(wanted / 60), minute: wanted % 60 }, timeZone);
    if (at > after) return at;
  }
  throw new Error('No scheduled run within a week');
}

/** The scheduled time before `at`, which a digest covers from. */
export function previousScheduledRun(schedule: Schedule, at: number) {
  let previous = at - 7 * day;
  for (let offset = 8; offset >= 1; offset -= 1) {
    const candidate = nextScheduledRun(schedule, at - offset * day);
    if (candidate < at) previous = Math.max(previous, candidate);
  }
  return previous;
}

export const waitDuration = ({ amount, unit }: { amount: number; unit: 'minutes' | 'hours' | 'days' }) =>
  amount * (unit === 'minutes' ? minute : unit === 'hours' ? 60 * minute : day);
/** The longest a step waits: well within the time Reno keeps activity, so what it waited for is still there. */
export const maxWait = 7 * day;
