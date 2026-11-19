import { ConvexError, v } from 'convex/values';
import { z } from 'zod';
import { action, internalMutation } from './_generated/server';
import { internal } from './_generated/api';
import { decrypt, requireUser } from './lib';
import { sentryOutcome, workspaceId } from './validators';
import { needsAttention, slackActivityDestination } from '../packages/core/index';
import { sentryGroupId, sentryIssueId, sentryIssueLocation, sentryOrganization, type SentryConnection, type SentryOutcome } from '../packages/core/sentry';

export class SentryReadError extends Error {
  constructor(readonly status: number) { super('Sentry read failed'); }
}

async function read(connection: SentryConnection, token: string, path: string, params?: URLSearchParams) {
  const host = connection.region === 'de' ? 'de.sentry.io' : 'us.sentry.io';
  const url = new URL(`https://${host}/api/0/organizations/${encodeURIComponent(connection.organization)}/${path}`);
  if (params) url.search = params.toString();
  const response = await fetch(url, {
    method: 'GET', redirect: 'error', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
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

async function loadIssue(connection: SentryConnection, token: string, id: string) {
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

export const check = action({
  args: { id: v.string(), workspaceId },
  handler: async (ctx, { id, workspaceId }): Promise<void> => {
    const userId = await requireUser(ctx);
    const detail = await ctx.runQuery(internal.workspace.itemForUser, { userId, id, workspaceId });
    const item = detail?.item;
    if (!item || item.app !== 'sentry' || item.type !== 'issue_resolve' || item.result !== 'ok') {
      throw new ConvexError('Choose a captured Sentry resolution.');
    }
    const location = sentryIssueLocation(item.refs.url);
    const issueId = sentryIssueId(item.refs.issue) ?? location?.id;
    if (!issueId) throw new ConvexError('This action is missing a Sentry issue ID.');
    const connection = await ctx.runQuery(internal.workspace.getConnection, { userId, workspaceId, provider: 'sentry' });
    if (!connection?.sentry) throw new ConvexError('Connect Sentry in this workspace to check the issue.');
    const organization = connection.sentry.organization;
    if (!sentryOrganization.test(organization) || [location?.organization, item.refs.sentryOrganization].some((slug) => slug && slug !== organization)) {
      throw new ConvexError('This issue belongs to a different Sentry organization.');
    }
    const checkedAt = Date.now();
    if (item.at > checkedAt) throw new ConvexError('This action is dated in the future. Check the linked device’s clock.');
    let outcome: SentryOutcome;
    try {
      outcome = await checkIssue(connection.sentry, await decrypt(connection.encryptedToken), issueId, item.at, checkedAt);
    } catch (error) {
      if (error instanceof SentryReadError && [401, 403, 404].includes(error.status)) {
        throw new ConvexError('The connected Sentry account couldn’t open this issue. Check the token and organization.');
      }
      throw new ConvexError('Reno couldn’t check this issue in Sentry. Try again.');
    }
    await ctx.runMutation(internal.sentry.saveCheck, { id, connectionId: connection._id, encryptedToken: connection.encryptedToken, outcome });
  },
});

export const saveCheck = internalMutation({
  args: { id: v.string(), connectionId: v.id('integrations'), encryptedToken: v.string(), outcome: sentryOutcome },
  handler: async (ctx, { id, connectionId, encryptedToken, outcome }) => {
    const connection = await ctx.db.get('integrations', connectionId);
    if (connection?.provider !== 'sentry' || connection.encryptedToken !== encryptedToken) {
      throw new ConvexError('The Sentry connection changed. Check the issue again.');
    }
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', connection.userId).eq('id', id)).unique();
    if (!item || item.workspaceId !== connection.workspaceId || item.app !== 'sentry' || item.type !== 'issue_resolve' || item.result !== 'ok') {
      throw new ConvexError('This Sentry action is unavailable.');
    }
    if ((item.sentryOutcome?.checkedAt ?? 0) <= outcome.checkedAt) {
      await ctx.db.patch('actions', item._id, { sentryOutcome: outcome });
      const checkedItem = { ...item, sentryOutcome: outcome };
      if (!needsAttention(item) && needsAttention(checkedItem)) {
        const { userId, workspaceId } = connection;
        const workspace = await ctx.db.query('workspace').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).unique();
        const destination = workspace && slackActivityDestination(workspace.settings, checkedItem);
        if (destination) {
          await ctx.scheduler.runAfter(0, internal.pipeline.deliverNotification, {
            notification: { kind: 'sentry', userId, workspaceId, id, destination },
          });
        }
      }
    }
    if ((connection.lastSyncAt ?? 0) <= outcome.checkedAt) await ctx.db.patch('integrations', connectionId, { lastSyncAt: outcome.checkedAt, error: undefined });
  },
});
