// Sentry's REST API, on the organization's own region.
import { z } from 'zod';
import { sentryGroupId, type SentryConnection, type SentryOutcome } from '../../../packages/core/sentry';
import { send } from './http';

const organizationUrl = (connection: SentryConnection, path: string) => {
  const host = connection.region === 'de' ? 'de.sentry.io' : 'us.sentry.io';
  return new URL(`https://${host}/api/0/organizations/${encodeURIComponent(connection.organization)}/${path}`);
};

/** A read from an organization's API, e.g. `issues/123/`. */
export function sentry(connection: SentryConnection, token: string, path: string, params?: URLSearchParams) {
  const url = organizationUrl(connection, path);
  if (params) url.search = params.toString();
  return send(url, { token, method: 'GET' });
}

/** Marks one issue unresolved, by its numeric ID. Needs Issues & Events → Write (event:write). Never retried. */
export function unresolveSentryIssue(connection: SentryConnection, token: string, id: string) {
  if (!sentryGroupId.test(id)) throw new Error('Sentry issue IDs are numeric');
  return send(organizationUrl(connection, `issues/${id}/`), { token, method: 'PUT', json: { status: 'unresolved' } });
}

export class SentryReadError extends Error {
  constructor(readonly status: number) { super('Sentry read failed'); }
}

async function read(connection: SentryConnection, token: string, path: string, params?: URLSearchParams) {
  const response = await sentry(connection, token, path, params);
  if (!response.ok) throw new SentryReadError(response.status);
  return response;
}

export async function probeSentry(connection: SentryConnection, token: string) {
  const response = await read(connection, token, 'issues/', new URLSearchParams({ per_page: '1' }));
  z.array(z.unknown()).parse(await response.json());
}

const issue = z.object({ id: z.string().regex(sentryGroupId), shortId: z.string(), status: z.string() });
const shortIssue = z.object({ organizationSlug: z.string(), groupId: z.string().regex(sentryGroupId), group: issue });
const eventPage = z.array(z.object({
  eventID: z.string().regex(/^[\da-f]{32}$/i), groupID: z.string().regex(sentryGroupId),
  dateCreated: z.string().transform(Date.parse).refine(Number.isFinite),
})).max(100);

/** One issue as Sentry has it now, by its numeric or short ID: its numeric ID, short ID and status. */
export async function loadIssue(connection: SentryConnection, token: string, id: string) {
  if (sentryGroupId.test(id)) {
    const row = issue.parse(await (await read(connection, token, `issues/${id}/`)).json());
    if (row.id !== id) throw new Error('Sentry issue changed');
    return row;
  }
  const row = shortIssue.parse(await (await read(connection, token, `shortids/${id}/`)).json());
  if (row.organizationSlug !== connection.organization || row.groupId !== row.group.id || row.group.shortId.toUpperCase() !== id) {
    throw new Error('Sentry issue changed');
  }
  return row.group;
}

function nextCursor(link: string | null) {
  const next = link?.split(/,(?=\s*<)/).find((part) => /;\s*rel="next"/.test(part));
  if (!next || !/;\s*results="true"/.test(next)) return;
  const cursor = /;\s*cursor="([\d:-]{1,120})"/.exec(next)?.[1];
  if (!cursor) throw new Error('Invalid Sentry pagination');
  return cursor;
}

export async function checkIssue(connection: SentryConnection, token: string, id: string, since: number, checkedAt: number): Promise<SentryOutcome> {
  const row = await loadIssue(connection, token, id);
  const params = new URLSearchParams({ start: new Date(since).toISOString(), end: new Date(checkedAt).toISOString(), per_page: '100' });
  const events = new Set<string>();
  let latestAt: number | undefined;
  let cursor: string | undefined;
  // Bound the bytes read for very busy issues. Report a lower bound when more pages exist.
  for (let page = 0; page < 5; page++) {
    if (cursor) params.set('cursor', cursor);
    const response = await read(connection, token, `issues/${row.id}/events/`, params);
    for (const event of eventPage.parse(await response.json())) {
      if (event.groupID !== row.id) throw new Error('Sentry event belongs to another issue');
      if (event.dateCreated <= since || event.dateCreated > checkedAt) continue;
      events.add(event.eventID.toLowerCase());
      latestAt = Math.max(latestAt ?? 0, event.dateCreated);
    }
    const next = nextCursor(response.headers.get('Link'));
    if (next && next === cursor) throw new Error('Sentry pagination repeated');
    cursor = next;
    if (!cursor) break;
  }
  const issueStatus = row.status === 'resolved' || row.status === 'unresolved' || row.status === 'ignored' ? row.status : 'other';
  return { checkedAt, events: events.size, capped: Boolean(cursor), latestAt, issueStatus,
    url: `https://${connection.organization}.sentry.io/issues/${row.id}/` };
}
