// Agent sessions: options for the session filter and one session with its actions.
import { v } from 'convex/values';
import { paginationOptsValidator } from 'convex/server';
import { query } from '../_generated/server';
import { assertWorkspace, requireUser } from '../model/auth';
import { toAction } from '../model/actions';
import { sessionData, sessionsWithDevices } from '../model/sessions';
import { contains } from '../model/search';
import { workspaceId } from '../validators';

export const options = query({
  args: { workspaceId, search: v.string(), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { workspaceId, search, paginationOpts }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const result = await ctx.db.query('sessions').withIndex('by_user_workspace_start', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId))
      .order('desc').paginate({ ...paginationOpts, numItems: Math.min(paginationOpts.numItems, 100) });
    const sessions = await sessionsWithDevices(ctx, result.page, { userId, workspaceId });
    const term = search.trim().toLowerCase();
    const page = term ? sessions.filter((session) => contains(term, [session.branch, session.repo, session.folder, session.machineLabel])) : sessions;
    return { ...result, page };
  },
});

export const selected = query({
  args: { workspaceId, ids: v.array(v.string()) },
  handler: async (ctx, { workspaceId, ids }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const rows = await Promise.all([...new Set(ids)].map((id) => ctx.db.query('sessions')
      .withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique()));
    return sessionsWithDevices(ctx, rows, { userId, workspaceId });
  },
});

export const detail = query({
  args: { id: v.string(), workspaceId },
  handler: async (ctx, { id, workspaceId }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const session = await ctx.db.query('sessions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    if (!session || session.workspaceId !== workspaceId) return null;
    const [actions, machine] = await Promise.all([
      ctx.db.query('actions').withIndex('by_user_session', (q) => q.eq('userId', userId).eq('sessionId', id)).order('desc').take(200),
      session.machineId ? ctx.db.get('machines', session.machineId) : null,
    ]);
    return { session: sessionData(session, machine?.label), actions: actions.map(toAction) };
  },
});
