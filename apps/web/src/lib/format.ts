const clockFormatter = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayFormatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

export const timeOf = (value: number) => clockFormatter.format(value);
export const dateOf = (value: number) => dayFormatter.format(value);
export const activityTime = (value: number) => ({ text: timeOf(value), dateTime: new Date(value).toISOString() });
