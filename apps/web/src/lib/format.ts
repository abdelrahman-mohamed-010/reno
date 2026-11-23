import { defaultPreferences, type Preferences } from '@reno/core';

type Format = Pick<Preferences, 'timeFormat' | 'dateFormat' | 'weekStart'>;
const pad = (value: number) => String(value).padStart(2, '0');

function clock(format: Preferences['timeFormat']) {
  const formatter = new Intl.DateTimeFormat(undefined, format === 'system' ? { hour: 'numeric', minute: '2-digit' }
    : format === '12h' ? { hour: 'numeric', minute: '2-digit', hourCycle: 'h12' } : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return (value: number) => formatter.format(value);
}

function calendar(format: Preferences['dateFormat']) {
  if (format === 'iso') return (value: number) => { const date = new Date(value); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; };
  const formatter = new Intl.DateTimeFormat(format === 'month' ? 'en-US' : format === 'day' ? 'en-GB' : undefined, { month: 'short', day: 'numeric' });
  return (value: number) => formatter.format(value);
}

/** The first day of the week: 0 is Sunday, 1 Monday. The browser's language decides for "system", where it can tell. */
function firstDay(start: Preferences['weekStart']): 0 | 1 | 2 | 3 | 4 | 5 | 6 | undefined {
  if (start !== 'system') return start === 'monday' ? 1 : 0;
  try {
    const locale = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    const day = (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay;
    return day === undefined ? undefined : (day % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
  } catch {
    return undefined;
  }
}

// The person's formats, set by the workspace shell from their preferences before the page renders.
let applied = '';
let time = clock(defaultPreferences.timeFormat);
let day = calendar(defaultPreferences.dateFormat);
let week = firstDay(defaultPreferences.weekStart);

export function applyFormats({ timeFormat, dateFormat, weekStart }: Format) {
  const key = [timeFormat, dateFormat, weekStart].join();
  if (key === applied) return;
  applied = key;
  time = clock(timeFormat);
  day = calendar(dateFormat);
  week = firstDay(weekStart);
}

/** What each choice looks like now, for the Preferences page: "14:05", "2:05 PM", "Nov 23". */
export const timeExample = (format: Preferences['timeFormat'], value = Date.now()) => clock(format)(value);
export const dateExample = (format: Preferences['dateFormat'], value = Date.now()) => calendar(format)(value);

export const timeOf = (value: number) => time(value);
export const dateOf = (value: number) => day(value);
export const weekStartsOn = () => week;
/** The inbox's day heading: "Today", or the date. */
export const dayTitle = (value: number) => new Date(value).toDateString() === new Date().toDateString() ? 'Today' : dateOf(value);
export const activityTime = (value: number) => ({ text: timeOf(value), dateTime: new Date(value).toISOString() });

/** "14:05" today, "Nov 18, 14:05" on another day. */
export function whenOf(value: number, now = Date.now()) {
  const same = new Date(value).toDateString() === new Date(now).toDateString();
  return same ? timeOf(value) : `${dateOf(value)}, ${timeOf(value)}`;
}

/** The full moment, with the year: "Nov 18 2026, 14:05", or "2026-11-18, 14:05". */
export function fullWhenOf(value: number) {
  const date = dateOf(value);
  const year = String(new Date(value).getFullYear());
  return `${date.includes(year) ? date : `${date} ${year}`}, ${timeOf(value)}`;
}

/** "in 8 min" or "in 45 s" until a time, never negative. */
export function untilOf(value: number, now = Date.now()) {
  const seconds = Math.max(0, Math.round((value - now) / 1000));
  if (seconds < 60) return `in ${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 90 ? `in ${minutes} min` : `in ${Math.round(minutes / 60)} h`;
}
