import { agents, viewQuery, type SavedView } from '@reno/core';
import type { IconName } from '@reno/ui';
import { routes, workspaceHref } from './routing';

/**
 * A saved view's icon, read from its own filters, so each view is told apart at a glance. The main glyph is what the
 * view is about (one app's or agent's logo, several apps, a session, a search). A small badge in its corner is the
 * state it narrows to (claims that didn't match, failed, snoozed…). A view with only a state shows that state; one with
 * no filters shows its page's icon.
 */
export type ViewGlyph = { logo?: string; icon?: IconName; badge?: { icon: IconName; tone: 'warn' | 'mute' } };

const apps = new Set(['github', 'linear', 'slack', 'vercel', 'sentry', 'database', 'operations', 'other']);

export function viewGlyph(view: Pick<SavedView, 'path' | 'query'>): ViewGlyph {
  const query = new URLSearchParams(view.query);
  const chosen = [...new Set(query.getAll('app'))].filter((app) => apps.has(app));
  const agent = agents.find((name) => name === query.get('agent'));
  const subject: Pick<ViewGlyph, 'logo' | 'icon'> | undefined = chosen.length === 1 ? { logo: chosen[0] }
    : agent ? { logo: agent }
      : chosen.length > 1 ? { icon: 'layers' }
        : query.getAll('session').length ? { icon: 'session' }
          : query.get('q') ? { icon: 'search' } : undefined;
  const claims = query.get('claims');
  const state: ViewGlyph['badge'] = claims === 'false' ? { icon: 'bad', tone: 'warn' }
    : claims === 'partly' || claims === 'cant_tell' ? { icon: 'help', tone: 'warn' }
      : claims === 'true' ? { icon: 'good', tone: 'mute' }
        : claims === 'any' ? { icon: 'quote', tone: 'mute' }
          : query.get('result') === 'error' ? { icon: 'alert', tone: 'warn' }
            : query.get('snooze') ? { icon: 'snooze', tone: 'mute' }
              : query.get('note') ? { icon: 'note', tone: 'mute' }
                : query.get('review') === 'reviewed' ? { icon: 'check', tone: 'mute' }
                  : query.get('when') || query.get('from') ? { icon: 'calendar', tone: 'mute' } : undefined;
  if (subject) return { ...subject, badge: state };
  if (state) return { icon: state.icon };
  return { icon: view.path === 'inbox' ? 'attention' : 'layers' };
}

export const viewPath = (view: Pick<SavedView, 'path'>) => view.path === 'inbox' ? routes.inbox : routes.all;
export const viewHref = (view: SavedView, workspaceId?: string) => workspaceHref(`${viewPath(view)}${view.query ? `?${view.query}` : ''}`, workspaceId);

/** The saved view this page is showing, if its filters are exactly a view's. */
export function currentView(views: SavedView[], pathname: string, search: URLSearchParams) {
  const path = pathname === routes.inbox ? 'inbox' : pathname === routes.all ? 'all' : undefined;
  const query = viewQuery(search);
  return path && views.find((view) => view.path === path && view.query === query);
}
