// Comments the agent posted: loading their text from GitHub or Linear, filling in a missing link or pull request after
// capture, and seeing whether a comment or Slack message the agent sent was edited or deleted outside Reno (lib/live.ts).
import { ConvexError, v } from 'convex/values';
import { internalMutation, internalQuery, action, internalAction } from '../_generated/server';
import type { Doc, Id } from '../_generated/dataModel';
import { internal } from '../_generated/api';
import { commentOperation, providerNames, redact, type CommentSource, type LiveState } from '../../packages/core/index';
import { commentTarget, linearCommentId, linearReviewComment, linearReviewTitle } from '../../packages/core/comments';
import { requireUser } from '../model/auth';
import { decrypt } from '../model/crypto';
import { loadSettings } from '../model/settings';
import { githubAccess } from '../integrations/providers/githubApp';
import { ProviderReadError } from '../integrations/providers/http';
import { locatable, needsText, followUp, fetchGithubCommentText, findGithubComment, findReviewPullRequest } from './lib/githubComments';
import { readComment } from './lib/commentSource';
import { currentClaims, queueClaims } from '../claims/lib/queue';
import { liveConnection, liveBatch, liveLease, livePerConnection, liveScan, liveThrottle, liveWatchPlan, lookAtMessage, lookLive, recordLive, type LiveConnection, type Recorded } from './lib/live';
import { messageLook, workspaceId } from '../validators';

const boundedText = (value?: string) => value === undefined ? undefined : redact(value).slice(0, 100);

export const load = action({
  args: { id: v.string(), workspaceId },
  handler: async (ctx, { id, workspaceId }): Promise<CommentSource> => {
    const userId = await requireUser(ctx);
    const detail = await ctx.runQuery(internal.inbox.items.itemForUser, { userId, id, workspaceId });
    const item = detail?.item;
    const operation = item && commentOperation(item);
    if (!item || item.result !== 'ok' || operation !== 'post' && operation !== 'edit' ||
        item.app !== 'github' && item.app !== 'linear') throw new ConvexError('A posted comment is required.');
    if (linearReviewComment(item)) throw new ConvexError('Linear doesn’t let apps read review comments. The captured text is what was posted.');

    const target = commentTarget(item);
    // No link was captured: find the comment on GitHub by author, time and pull request, and keep it on the action.
    if (item.app === 'github' && !target && locatable(item)) {
      const connection = await ctx.runQuery(internal.integrations.connections.get, { userId, workspaceId, provider: 'github' });
      if (!connection) throw new ConvexError('Connect GitHub in this workspace to find the comment.');
      const found = await findGithubComment(await githubAccess(connection, locatable(item)!.repo, 'read'), item);
      if (found === 'ambiguous') throw new ConvexError('More than one comment from your account was posted there at that time, so Reno won’t guess which one.');
      if (found === 'none') throw new ConvexError('Reno couldn’t find a comment from your account on GitHub from that time. It may have been deleted.');
      await ctx.runMutation(internal.inbox.comments.saveFollowUp, { userId, workspaceId, actionId: item.id, ...found });
      return { body: found.body ?? '', url: found.url, author: found.author };
    }
    if (!target) throw new ConvexError('Reno needs an exact comment reference.');

    const connection = await ctx.runQuery(internal.integrations.connections.get, { userId, workspaceId, provider: item.app });
    if (!connection) throw new ConvexError(`Connect ${providerNames[item.app]} in this workspace to load the comment.`);
    try {
      const token = target.app === 'github' ? await githubAccess(connection, target.repo, 'read') : await decrypt(connection.encryptedToken);
      const row = await readComment(token, target);
      const body = redact(row.body).slice(0, 5000);
      const author = boundedText(row.author);
      // Keep what was loaded, so the text, its claims and Undo stay without loading again.
      if (item.content === undefined && item.agentEdit?.revision) {
        await ctx.runMutation(internal.inbox.comments.saveCapturedEditBody, { userId, workspaceId, actionId: item.id, revision: item.agentEdit.revision, body });
      } else if (!item.content && row.url && (body || target.app === 'github')) {
        await ctx.runMutation(internal.inbox.comments.saveFollowUp, { userId, workspaceId, actionId: item.id, url: row.url, commentId: row.id, body, author: author ?? '' });
      }
      return { body, url: row.url, author, destination: boundedText(row.destination) };
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      if (error instanceof ProviderReadError && (error.status === 401 || error.status === 403 || error.status === 404)) {
        throw new ConvexError(`The connected ${providerNames[item.app]} account couldn’t open this comment.`);
      }
      throw new ConvexError(`Reno couldn’t load this comment from ${providerNames[item.app]}.`);
    }
  },
});

export const followUpTarget = internalQuery({
  args: { userId: v.string(), workspaceId, actionId: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId || !followUp(item)) return null;
    const connection = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'github')).unique();
    return connection ? { item, connection: { encryptedToken: connection.encryptedToken, githubApp: connection.githubApp } } : null;
  },
});

export const saveFollowUp = internalMutation({
  args: { userId: v.string(), workspaceId, actionId: v.string(), url: v.string(), commentId: v.string(), body: v.optional(v.string()), author: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId, url, commentId, body, author }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId || item.agentEdit) return;
    const operation = commentOperation(item);
    // The provider action verified the returned Linear ID, issue and URL before saving it.
    const linear = item.app === 'linear' && item.result === 'ok' && !item.content &&
      (operation === 'post' || operation === 'edit') && Boolean(linearCommentId(commentId));
    if (!followUp(item) && !linear) return;
    const content = !item.content && body ? body : undefined;
    await ctx.db.patch('actions', item._id, { refs: { ...item.refs, url, commentId, ...(author && { author }) }, ...(content && { content }) });
    // The text arrived late, so check its claims now, exactly as if it had come with the action.
    if (content) {
      await queueClaims(ctx, await loadSettings(ctx, { userId, workspaceId }), { userId, workspaceId, actionId, item: { ...item, content } });
    }
  },
});

const editScope = { userId: v.string(), workspaceId, actionId: v.string(), revision: v.string() };

export const saveCapturedEditBody = internalMutation({
  args: { ...editScope, body: v.string() },
  handler: async (ctx, { actionId, body, revision, ...scope }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', scope.userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== scope.workspaceId || item.agentEdit?.revision !== revision || item.content !== undefined) return;
    await ctx.db.patch('actions', item._id, { content: body });
    await queueClaims(ctx, await loadSettings(ctx, scope), { ...scope, actionId, item: { ...item, content: body } });
  },
});

/** A captured edit can return a link alone, for example when the command supplies a body file. */
export const readCapturedEdit = internalAction({
  args: editScope,
  handler: async (ctx, args): Promise<void> => {
    const { actionId, revision, ...scope } = args;
    const { item } = await ctx.runQuery(internal.inbox.items.itemForUser, { ...scope, id: actionId }) ?? {};
    if (!item || item.agentEdit?.revision !== revision || item.content !== undefined) return;
    const target = commentTarget(item);
    if (!target) return;
    const connection = await ctx.runQuery(internal.integrations.connections.get, { ...scope, provider: target.app });
    if (!connection) return;
    try {
      const token = target.app === 'github' ? await githubAccess(connection, target.repo, 'read') : await decrypt(connection.encryptedToken);
      const { body } = await readComment(token, target);
      await ctx.runMutation(internal.inbox.comments.saveCapturedEditBody, { ...args, body: redact(body).slice(0, 5000) });
    } catch { /* The original link is still available when the provider cannot read the new text. */ }
  },
});

/** Runs after capture when GitHub is connected. Quiet on purpose: if it can't be sure, nothing changes. */
export const locateGithubComment = internalAction({
  args: { userId: v.string(), workspaceId, actionId: v.string() },
  handler: async (ctx, args): Promise<void> => {
    const data = await ctx.runQuery(internal.inbox.comments.followUpTarget, args);
    if (!data) return;
    try {
      const known = needsText(data.item);
      const repo = known?.repo ?? locatable(data.item)!.repo;
      const token = await githubAccess(data.connection, repo, 'read');
      const found = known ? await fetchGithubCommentText(token, known) : await findGithubComment(token, data.item);
      if (typeof found === 'object') await ctx.runMutation(internal.inbox.comments.saveFollowUp, { ...args, ...found });
    } catch { /* Left as captured. "Find on GitHub" on the item can try again. */ }
  },
});

export const reviewTarget = internalQuery({
  args: { userId: v.string(), workspaceId, actionId: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId || !item.refs.review || item.refs.pr) return null;
    const session = await ctx.db.query('sessions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', item.sessionId)).unique();
    const repo = item.refs.repo ?? (session && session.workspaceId === workspaceId ? session.repo : undefined);
    const connection = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'github')).unique();
    return repo && connection ? { review: item.refs.review, repo, connection: { encryptedToken: connection.encryptedToken, githubApp: connection.githubApp } } : null;
  },
});

export const saveReview = internalMutation({
  args: { userId: v.string(), workspaceId, actionId: v.string(), repo: v.optional(v.string()), pr: v.optional(v.number()) },
  handler: async (ctx, { userId, workspaceId, actionId, repo, pr }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) return;
    const linked = repo && pr && !item.refs.pr ? { ...item, refs: { ...item.refs, repo, pr }, title: linearReviewTitle(item, pr) } : item;
    if (linked !== item) {
      await ctx.db.patch('actions', item._id, { refs: linked.refs, title: linked.title });
      // Checked before the pull request was known: those results can change now, so they're replaced.
      for (const row of await currentClaims(ctx, userId, item.id).take(50)) {
        if (row.job && !row.closedAt) await ctx.scheduler.cancel(row.job);
        await ctx.db.delete('statements', row._id);
      }
      await ctx.db.patch('actions', item._id, { claimState: undefined, claimCount: undefined, claimAttention: undefined, claimResolved: undefined });
    }
    // Claims waited for the pull request. They run now either way; without it they say what couldn't be linked.
    await queueClaims(ctx, await loadSettings(ctx, { userId, workspaceId }), { userId, workspaceId, actionId, item: linked });
  },
});

/** Runs after capture for a comment on a Linear review, before its claims are checked. */
export const linkLinearReview = internalAction({
  args: { userId: v.string(), workspaceId, actionId: v.string(), attempt: v.number() },
  handler: async (ctx, { attempt, ...args }): Promise<void> => {
    const data = await ctx.runQuery(internal.inbox.comments.reviewTarget, args);
    let found: Awaited<ReturnType<typeof findReviewPullRequest>> = 'none';
    try {
      if (data) {
        const connection = data.connection;
        found = await findReviewPullRequest((repo) => githubAccess(connection, repo, 'read'), data.repo, data.review);
      }
    } catch { /* GitHub didn't answer. Try once more, then check the claims without the link. */ }
    // GitHub's search index can lag a pull request opened moments ago.
    if (data && found === 'none' && attempt === 0) {
      await ctx.scheduler.runAfter(60_000, internal.inbox.comments.linkLinearReview, { ...args, attempt: 1 });
      return;
    }
    await ctx.runMutation(internal.inbox.comments.saveReview, { ...args, ...(typeof found === 'object' ? found : {}) });
  },
});

// ---------------------------------------------------------------------------------------------
// The message as it is now: still there, edited or deleted outside Reno, or "can't tell" (lib/live.ts).

const liveScope = { userId: v.string(), workspaceId, actionId: v.string() };

/** The item and the connection its message is read with. Null when it isn't the person's in this workspace. */
export const liveContext = internalQuery({
  args: liveScope,
  handler: async (ctx, { userId, workspaceId, actionId }): Promise<{ item: Doc<'actions'>; connection: LiveConnection | null } | null> => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) return null;
    return { item, connection: await liveConnection(ctx, item) };
  },
});

/**
 * Records what a look found (`look`, at `checkedAt`), and resolves what it settles. `by`: who deleted it, when Reno
 * knows. `watched`: a scheduled look, which moves the item on to its next one.
 */
export const saveLive = internalMutation({
  args: { ...liveScope, look: messageLook, checkedAt: v.number(), by: v.optional(v.union(v.literal('reno'), v.literal('someone'))), watched: v.optional(v.boolean()) },
  handler: async (ctx, { userId, workspaceId, actionId, look, checkedAt, by, watched }): Promise<Recorded | null> => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) return null;
    return recordLive(ctx, item, look, checkedAt, { by, watched });
  },
});

/**
 * Looks at the comment or Slack message the agent sent, as it is now, when you open the item: still there (`present`),
 * edited or deleted by someone outside Reno, or `unknown` with a `note` that says why. At most once every five minutes
 * per item; a message known to be deleted isn't looked at again. Returns the item's `live` state (null: nothing to look at).
 */
export const refreshLive = action({
  args: { workspaceId, actionId: v.string() },
  handler: async (ctx, { workspaceId, actionId }): Promise<LiveState | null> => {
    const userId = await requireUser(ctx);
    const found = await lookLive(ctx, { userId, workspaceId }, actionId, liveThrottle);
    if (!found) throw new ConvexError('This action is unavailable.');
    return found.live;
  },
});

type LiveJob = { userId: string; workspaceId?: Id<'workspaces'>; actionId: string; item: Doc<'actions'>; connection: LiveConnection | null };

/**
 * The scheduled looks that are due: a small batch, a few per connection, each held for a while (`liveLease`) so an
 * overlapping run doesn't take it too. Items that need no look (out of Needs attention, reviewed, already looked at, or
 * past the window) move on to their next look, or stop being watched, without any request.
 */
export const takeLiveLooks = internalMutation({
  args: { now: v.number() },
  handler: async (ctx, { now }): Promise<LiveJob[]> => {
    const due = await ctx.db.query('actions').withIndex('by_live_watch', (q) => q.gt('liveWatch', 0).lte('liveWatch', now)).take(liveScan);
    const jobs: LiveJob[] = [];
    const perConnection = new Map<string, number>();
    for (const item of due) {
      const plan = liveWatchPlan(item, now);
      if (!plan.look) {
        await ctx.db.patch('actions', item._id, { liveWatch: plan.next });
        continue;
      }
      const key = `${item.userId}:${item.workspaceId ?? ''}:${item.app}`;
      const taken = perConnection.get(key) ?? 0;
      // The rest stay due for the next run.
      if (jobs.length >= liveBatch || taken >= livePerConnection) continue;
      perConnection.set(key, taken + 1);
      await ctx.db.patch('actions', item._id, { liveWatch: now + liveLease });
      jobs.push({ userId: item.userId, workspaceId: item.workspaceId, actionId: item.id, item, connection: await liveConnection(ctx, item) });
    }
    return jobs;
  },
});

/**
 * Every few minutes: looks again at messages in Needs attention, an hour, six hours and a day after the agent sent them.
 * Looks with one connection run one after another and stop at the first 401, 403 or 429 (those items come back after
 * their lease); different connections run side by side.
 */
export const watchLive = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const jobs = await ctx.runMutation(internal.inbox.comments.takeLiveLooks, { now: Date.now() });
    const byConnection = new Map<string, LiveJob[]>();
    for (const job of jobs) {
      const key = `${job.userId}:${job.workspaceId ?? ''}:${job.item.app}`;
      byConnection.set(key, [...byConnection.get(key) ?? [], job]);
    }
    // Well inside an action's time limit; what's left comes back after its lease.
    const until = Date.now() + 4 * 60_000;
    await Promise.all([...byConnection.values()].map(async (queue) => {
      for (const job of queue) {
        if (Date.now() > until) return;
        const { look, stop } = await lookAtMessage(job.item, job.connection);
        // Told to slow down: nothing was learned, so nothing is recorded.
        if (stop !== 'limited') {
          await ctx.runMutation(internal.inbox.comments.saveLive, {
            userId: job.userId, workspaceId: job.workspaceId, actionId: job.actionId, look, checkedAt: Date.now(), watched: true,
          });
        }
        if (stop) return;
      }
    }));
  },
});
