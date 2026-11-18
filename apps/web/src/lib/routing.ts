export const routes = { inbox: '/inbox', all: '/all', onboarding: '/onboarding', docs: '/docs' } as const;

export const settingsRoutes = {
  profile: '/settings', devices: '/settings/devices', notifications: '/settings/notifications',
  rules: '/settings/rules', integrations: '/settings/integrations',
} as const;

export const withQuery = (path: string, query: URLSearchParams) => query.size ? `${path}?${query}` : path;
export const sessionUrl = (id: string) => withQuery(routes.all, new URLSearchParams({ session: id }));
export const docUrl = (topic: string) => `${routes.docs}/${encodeURIComponent(topic)}`;

export function workspaceHref(path: string, workspaceId?: string) {
  if (!workspaceId || workspaceId === 'personal') return path;
  const [pathname, query] = path.split('?');
  const params = new URLSearchParams(query);
  params.set('workspace', workspaceId);
  return withQuery(pathname, params);
}

export function returnPath(state: unknown) {
  if (!state || typeof state !== 'object' || !('returnTo' in state)) return undefined;
  const path = state.returnTo;
  if (typeof path === 'string' && /^\/(?:inbox|all|sessions|onboarding|settings|integrations|rules|claims|actions|docs)(?:[/?]|$)/.test(path)) return path;
}
