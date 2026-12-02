import { dateOf, timeOf } from '@/lib/format';
import { routes, settingsRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import type { useInbox } from './use-inbox';

type Feed = ReturnType<typeof useInbox>['feed'];

/** When the agents last did something: "at 3:12 PM" today, else "on Nov 18 at 3:12 PM". */
const lastAt = (at: number) => new Date(at).toDateString() === new Date().toDateString() ? `at ${timeOf(at)}` : `on ${dateOf(at)} at ${timeOf(at)}`;

/** What the list says when it has nothing to show, and where it points. Caught up is calm: one sentence, one button. */
export function useActivityList({ feed, filtered, attention }: { feed: Feed; filtered: boolean; attention: boolean }) {
  const { snapshot, workspaceId } = useWorkspace();
  const total = snapshot.activity?.total ?? 0;
  const latest = snapshot.activity?.latest;
  const collectorLinked = snapshot.machines.some((machine) => !machine.revokedAt);

  const emptyAction = !filtered && total === 0 && !collectorLinked ? { href: routes.onboarding, label: 'Link agents' }
    : !filtered && total === 0 && !snapshot.folders.length ? { href: settingsRoutes.devices, label: 'Link a folder' }
      : attention && total > 0 ? { href: routes.all, label: 'View all actions' } : undefined;

  return {
    empty: feed.results.length === 0 && feed.status === 'Exhausted' ? {
      title: filtered ? 'No matching activity' : attention ? 'Nothing needs you' : 'No actions yet',
      description: filtered ? 'Change the search or clear your filters.'
        : attention ? latest ? `Your agents’ last action was ${lastAt(latest)}. Anything that needs a closer look appears here.`
          : 'Anything that needs a closer look appears here.'
        : 'New actions appear here when your agent uses a tracked tool in a linked folder.',
      action: emptyAction && { ...emptyAction, href: workspaceHref(emptyAction.href, workspaceId) },
    } : undefined,
  };
}
