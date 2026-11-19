// Sentry's REST API, on the organization's own region.
import type { SentryConnection } from '../../packages/core/sentry';
import { send } from './http';

/** A read from an organization's API, e.g. `issues/123/`. */
export function sentry(connection: SentryConnection, token: string, path: string, params?: URLSearchParams) {
  const host = connection.region === 'de' ? 'de.sentry.io' : 'us.sentry.io';
  const url = new URL(`https://${host}/api/0/organizations/${encodeURIComponent(connection.organization)}/${path}`);
  if (params) url.search = params.toString();
  return send(url, { token, method: 'GET' });
}
