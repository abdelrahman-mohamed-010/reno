import { viewQuery, type SavedView } from '@reno/core';
import { routes, workspaceHref } from './routing';

export const viewPath = (view: Pick<SavedView, 'path'>) => view.path === 'inbox' ? routes.inbox : routes.all;
export const viewHref = (view: SavedView, workspaceId?: string) => workspaceHref(`${viewPath(view)}${view.query ? `?${view.query}` : ''}`, workspaceId);

/** The saved view this page is showing, if its filters are exactly a view's. */
export function currentView(views: SavedView[], pathname: string, search: URLSearchParams) {
  const path = pathname === routes.inbox ? 'inbox' : pathname === routes.all ? 'all' : undefined;
  const query = viewQuery(search);
  return path && views.find((view) => view.path === path && view.query === query);
}
