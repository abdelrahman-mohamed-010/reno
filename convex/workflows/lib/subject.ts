// What a workflow event is about: the captured action, the claim and the session, read fresh and scoped to the
// workspace. Shared by dispatch and the steps.
import type { QueryCtx } from '../../_generated/server';
import type { Doc, Id } from '../../_generated/dataModel';
import { displayTitle, slackId, type WorkflowEvent } from '../../../packages/core/index';

export type Scope = { userId: string; workspaceId?: Id<'workspaces'> };
export type Subject = { item?: Doc<'actions'>; claim?: Doc<'statements'>; session?: Doc<'sessions'>; title: string };

export async function findAction(ctx: QueryCtx, { userId, workspaceId }: Scope, id: string) {
  const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
  return item && item.workspaceId === workspaceId ? item : null;
}

/** A current statement: one from an earlier version of an edited message is archived and no longer counts. */
export async function findClaim(ctx: QueryCtx, { userId, workspaceId }: Scope, id: string) {
  const claim = await ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
  return claim && claim.workspaceId === workspaceId && !claim.archivedAt ? claim : null;
}

export async function findSession(ctx: QueryCtx, { userId, workspaceId }: Scope, id: string) {
  const session = await ctx.db.query('sessions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
  return session && session.workspaceId === workspaceId ? session : null;
}

export function actionTitle(item: Doc<'actions'>) {
  const title = displayTitle(item);
  const place = item.slackNames?.channel ?? (slackId.test(item.destination) ? '' : item.destination);
  return place && !title.includes(place) ? `${title} · ${place}` : title;
}

const quoted = (text: string) => `“${text.length > 120 ? `${text.slice(0, 117)}…` : text}”`;

/** The event's subject, or null when it's gone (deleted by retention, or an edited message's old claim). */
export async function eventSubject(ctx: QueryCtx, scope: Scope, event: WorkflowEvent): Promise<Subject | null> {
  switch (event.type) {
    case 'action':
    case 'sentry': {
      const item = await findAction(ctx, scope, event.actionId);
      return item && { item, title: actionTitle(item) };
    }
    case 'claim': {
      const [item, claim] = await Promise.all([findAction(ctx, scope, event.actionId), findClaim(ctx, scope, event.claimId)]);
      return item && claim && { item, claim, title: quoted(claim.quote) };
    }
    case 'session': {
      const session = await findSession(ctx, scope, event.sessionId);
      if (!session) return null;
      const where = [session.repo, session.branch && `(${session.branch})`].filter(Boolean).join(' ');
      return { session, title: where ? `Session ended in ${where}` : 'Session ended' };
    }
    case 'schedule': return { title: 'Scheduled run' };
  }
}
