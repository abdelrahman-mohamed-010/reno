const clockFormatter = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayFormatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

export const timeOf = (value: number) => clockFormatter.format(value);
export const dateOf = (value: number) => dayFormatter.format(value);
/** The inbox's day heading: "Today", or the date. */
export const dayTitle = (value: number) => new Date(value).toDateString() === new Date().toDateString() ? 'Today' : dateOf(value);
export const activityTime = (value: number) => ({ text: timeOf(value), dateTime: new Date(value).toISOString() });

/** "14:05" today, "Nov 18, 14:05" on another day. */
export function whenOf(value: number, now = Date.now()) {
  const same = new Date(value).toDateString() === new Date(now).toDateString();
  return same ? timeOf(value) : `${dateOf(value)}, ${timeOf(value)}`;
}

/** "in 8 min" or "in 45 s" until a time, never negative. */
export function untilOf(value: number, now = Date.now()) {
  const seconds = Math.max(0, Math.round((value - now) / 1000));
  if (seconds < 60) return `in ${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 90 ? `in ${minutes} min` : `in ${Math.round(minutes / 60)} h`;
}
