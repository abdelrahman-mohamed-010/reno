/** Items viewed lately in this browser, per workspace, for the command menu's Recent list. */
export type RecentItem = { id: string; title: string; service: string; at: number };

const limit = 6;
const key = (workspaceId?: string) => `reno.recent.${workspaceId ?? 'personal'}`;
const valid = (value: unknown): value is RecentItem => typeof value === 'object' && value !== null
  && typeof (value as RecentItem).id === 'string' && typeof (value as RecentItem).title === 'string'
  && typeof (value as RecentItem).service === 'string' && typeof (value as RecentItem).at === 'number';

export function readRecent(workspaceId?: string): RecentItem[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key(workspaceId)) ?? '[]');
    return Array.isArray(value) ? value.filter(valid).slice(0, limit) : [];
  } catch {
    return [];
  }
}

export function rememberItem(workspaceId: string | undefined, item: RecentItem) {
  try {
    const list = [item, ...readRecent(workspaceId).filter(({ id }) => id !== item.id)].slice(0, limit);
    localStorage.setItem(key(workspaceId), JSON.stringify(list));
  } catch { /* Private windows can refuse storage; Recent just stays empty. */ }
}
