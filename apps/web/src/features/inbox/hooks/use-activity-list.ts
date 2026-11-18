import { dateOf } from '@/lib/format';
import { routes, settingsRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import type { useInbox } from './use-inbox';

type Feed = ReturnType<typeof useInbox>['feed'];

export function useActivityList({ feed, filtered, attention }: { feed: Feed; filtered: boolean; attention: boolean }) {
  const { snapshot, workspaceId } = useWorkspace();
  const total = snapshot.activity?.total ?? 0;
  const collectorLinked = snapshot.machines.some((machine) => !machine.revokedAt);
  const byDay = new Map<string, Feed['results']>();
  for (const row of feed.results) {
    const day = new Date(row.item.at).toDateString();
    const rows = byDay.get(day);
    if (rows) rows.push(row);
    else byDay.set(day, [row]);
  }
  const today = new Date().toDateString();
  const groups = [...byDay].map(([day, rows]) => ({ day, rows, title: day === today ? 'Today' : dateOf(rows[0].item.at) }));

  const emptyAction = !filtered && total === 0 && !collectorLinked ? { href: routes.onboarding, label: 'Link Claude Code' }
    : !filtered && total === 0 && !snapshot.folders.length ? { href: settingsRoutes.devices, label: 'Link a folder' }
      : attention && total > 0 ? { href: routes.all, label: 'View all actions' } : undefined;

  return {
    groups,
    empty: groups.length === 0 && feed.status === 'Exhausted' ? {
      title: filtered ? 'No matching activity' : attention ? 'You’re caught up' : 'No actions yet',
      description: filtered ? 'Change the search or clear your filters.' : attention ? 'Actions that need a closer look appear here.'
        : 'New actions appear here when Claude Code uses a tracked tool in a linked folder.',
      action: emptyAction && { ...emptyAction, href: workspaceHref(emptyAction.href, workspaceId) },
    } : undefined,
  };
}
