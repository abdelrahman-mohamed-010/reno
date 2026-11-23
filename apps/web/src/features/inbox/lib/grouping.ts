import { claimAlarm, needsAttention, type Action, type Session } from '@reno/core';
import { sessionLabel } from './session';

export const groupings = [
  { value: 'day', label: 'Day', icon: 'calendar' }, { value: 'session', label: 'Session', icon: 'session' }, { value: 'repo', label: 'Repository', icon: 'github' },
] as const;
export type GroupBy = typeof groupings[number]['value'];
export const isGroupBy = (value: unknown): value is GroupBy => groupings.some((grouping) => grouping.value === value);

type Row = { item: Action; session?: Session };
export type Problem = { label: string; tone: 'bad' | 'warn' };
export type FeedGroup<R extends Row = Row> = {
  key: string; title: string; rows: R[];
  /** When the group's newest action happened. */
  latest: number;
  /** Where a session worked ("acme/api"), or how many sessions touched a repository. */
  detail?: string;
  /** What needs a look, most serious first: "1 false claim", "2 failed". */
  problems: Problem[];
  unreviewed: number;
};

const repoOf = ({ item, session }: Row) => item.refs.repo ?? session?.repo;
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export function problemsOf(items: Action[]): Problem[] {
  const failed = items.filter(({ result }) => result === 'error').length;
  const untrue = items.filter(({ result, claimState }) => result !== 'error' && claimAlarm(claimState)).length;
  const other = items.filter((item) => item.result !== 'error' && !claimAlarm(item.claimState) && !item.reviewed && needsAttention(item)).length;
  return [
    ...untrue ? [{ label: plural(untrue, 'false claim'), tone: 'bad' as const }] : [],
    ...failed ? [{ label: `${failed} failed`, tone: 'bad' as const }] : [],
    ...other ? [{ label: `${other} ${other === 1 ? 'needs' : 'need'} attention`, tone: 'warn' as const }] : [],
  ];
}

/**
 * The feed in groups. Rows arrive newest first. A day or a repo keeps that order; a session reads like a story,
 * oldest first, since it's one run of work. Groups are ordered by their newest action.
 */
export function groupRows<R extends Row>(rows: R[], by: GroupBy): FeedGroup<R>[] {
  const keyOf = (row: R) => by === 'session' ? row.item.sessionId : by === 'repo' ? repoOf(row)?.toLowerCase() ?? '' : new Date(row.item.at).toDateString();
  const byKey = new Map<string, R[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const list = byKey.get(key);
    if (list) list.push(row);
    else byKey.set(key, [row]);
  }
  return [...byKey].map(([key, list]) => {
    const items = list.map(({ item }) => item);
    const latest = Math.max(...items.map(({ at }) => at));
    const first = list[0];
    const group = { key, latest, problems: problemsOf(items), unreviewed: items.filter(({ reviewed }) => !reviewed).length };
    if (by === 'session') return { ...group, rows: [...list].sort((a, b) => a.item.at - b.item.at), title: sessionLabel(first.session), detail: repoOf(first) };
    if (by === 'repo') {
      const runs = new Set(items.map(({ sessionId }) => sessionId)).size;
      return { ...group, rows: list, title: repoOf(first) ?? 'No repository', detail: plural(runs, 'session') };
    }
    return { ...group, rows: list, title: '' };
  }).sort((a, b) => b.latest - a.latest);
}

/** The next item to review after `current` in display order, wrapping to the top. */
export function nextToReview<R extends Row>(rows: R[], current: string) {
  const index = rows.findIndex(({ item }) => item.id === current);
  const open = ({ item }: R) => !item.reviewed && item.id !== current;
  return rows.slice(index + 1).find(open) ?? rows.slice(0, Math.max(index, 0)).find(open);
}
