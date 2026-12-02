import { ConvexError, v } from 'convex/values';
import { action, internalMutation, internalQuery } from '../_generated/server';
import { internal } from '../_generated/api';
import { actionCaptureRule, applyRedactionRules, captureMode, classify, defaultSettings, failureGrace, slackId, slackMentions, type Action } from '../../packages/core/index';
import { recordRedone } from './lib/redone';
import { recordRepeat } from './lib/repeats';
import { queueWorkflowEvent } from '../workflows/lib/events';
import { randomToken, sha256 } from '../model/crypto';
import { requireUser } from '../model/auth';
import { workspaceRow } from '../model/settings';
import { followUp } from '../inbox/lib/githubComments';
import { markChecking, queueClaims } from '../claims/lib/queue';
import { capture } from '../validators';
import { deletedBefore, linkAgentDelete, mergeCapturedMessage } from './lib/messageEdits';
import { ingestLimits } from './lib/ingestLimit';
import { firstLiveLook } from '../inbox/lib/live';
import { pullRequestTextMissing } from './pullRequests';

export const pairCode = action({
  args: {},
  handler: async (ctx): Promise<string> => {
    const userId = await requireUser(ctx);
    const code = randomToken('pair_');
    await ctx.runMutation(internal.capture.ingest.storeCode, { userId, codeHash: await sha256(code) });
    return code;
  },
});
export const storeCode = internalMutation({
  args: { userId: v.string(), codeHash: v.string() },
  handler: async (ctx, args) => {
    const prior = await ctx.db.query('pairCodes').withIndex('by_user', (q) => q.eq('userId', args.userId)).take(25);
    const now = Date.now();
    const expired = prior.filter((row) => row.expiresAt <= now);
    if (prior.length - expired.length >= 10) throw new ConvexError('Use an existing setup command or wait for one to expire.');
    for (const row of expired) await ctx.db.delete('pairCodes', row._id);
    await ctx.db.insert('pairCodes', { ...args, expiresAt: now + 10 * 60_000 });
  },
});
export const confirmPair = internalMutation({
  args: { codeHash: v.string(), tokenHash: v.string() },
  handler: async (ctx, { codeHash, tokenHash }) => {
    const machine = await ctx.db.query('machines').withIndex('by_token', (q) => q.eq('tokenHash', tokenHash)).unique();
    const pair = await ctx.db.query('pairCodes').withIndex('by_hash', (q) => q.eq('codeHash', codeHash)).unique();
    if (!machine || machine.revokedAt || !pair || pair.expiresAt <= Date.now()) return 'invalid';
    if (pair.userId !== machine.userId) return 'wrong-account';
    await ctx.db.delete('pairCodes', pair._id);
    return 'paired';
  },
});
export const redeem = internalMutation({
  args: { codeHash: v.string(), label: v.string(), tokenHash: v.string() },
  handler: async (ctx, { codeHash, label, tokenHash }) => {
    const pair = await ctx.db.query('pairCodes').withIndex('by_hash', (q) => q.eq('codeHash', codeHash)).unique();
    if (!pair || pair.expiresAt < Date.now()) return false;
    await ctx.db.delete('pairCodes', pair._id);
    await ctx.db.insert('machines', { userId: pair.userId, label, tokenHash, createdAt: Date.now() });
    return true;
  },
});
export const logout = internalMutation({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }) => {
    const machine = await ctx.db.query('machines').withIndex('by_token', (q) => q.eq('tokenHash', tokenHash)).unique();
    if (machine && !machine.revokedAt) await ctx.db.patch('machines', machine._id, { revokedAt: Date.now() });
  },
});
export const machineValid = internalQuery({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }) => {
    const machine = await ctx.db.query('machines').withIndex('by_token', (q) => q.eq('tokenHash', tokenHash)).unique();
    return Boolean(machine && !machine.revokedAt);
  },
});
const lastSeenEvery = 60_000;
/**
 * Workflows hear of a Slack message a few seconds late when Reno looks up its names: by then they know the channel's
 * name and the time zones of the people it was for (the "night for them" condition).
 */
const slackNamesGrace = 5_000;

/** A Slack message whose conversation or @mentions Reno looks up by ID after capture (integrations/slackDirectory.ts). */
const slackLookup = (action: Action) => action.app === 'slack' &&
  ([action.refs.channel, action.destination].some((value) => value && slackId.test(value)) || slackMentions(action.content).length > 0);

export const ingest = internalMutation({
  args: { tokenHash: v.string(), capture, folderLinkId: v.string(), folderRevision: v.number() },
  handler: async (ctx, { tokenHash, capture: incoming, folderLinkId, folderRevision }) => {
    const machine = await ctx.db.query('machines').withIndex('by_token', (q) => q.eq('tokenHash', tokenHash)).unique();
    if (!machine || machine.revokedAt) return 'unauthorized';
    // Every call counts, recorded or not: the limit is about load, not about what Reno keeps.
    const allowed = await ingestLimits.limit(ctx, 'ingest', { key: machine._id });
    if (!allowed.ok) return { limited: true, retryAfter: allowed.retryAfter } as const;
    if (folderRevision !== (machine.folderRevision ?? 0)) return 'stale';
    const userId = machine.userId;
    const linkId = ctx.db.normalizeId('folderLinks', folderLinkId);
    const link = linkId && await ctx.db.get('folderLinks', linkId);
    if (!link || link.userId !== userId || link.machineId !== machine._id || link.status !== 'linked' ||
        incoming.at < link.createdAt || incoming.at < (machine.folderRemovedAt ?? 0)) return 'unlinked';
    // Older collectors still send the agent's final message. Only what it sends to people is recorded.
    if (incoming.kind === 'stop' || incoming.kind === 'report') return 'accepted';
    const workspaceId = link.workspaceId;
    const workspace = await workspaceRow(ctx, { userId, workspaceId });
    const settings = workspace?.settings ?? defaultSettings;
    const summary = classify(incoming, settings.overrides);
    const mode = summary && captureMode(settings, actionCaptureRule(summary));
    if (incoming.kind === 'tool' && (!mode || mode === 'skip')) return 'accepted';
    const findSession = (id: string) => ctx.db.query('sessions')
      .withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    const findEvent = (id: string) => ctx.db.query('events')
      .withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    const legacySession = workspaceId ? null : await findSession(incoming.sessionId);
    const reuseLegacy = legacySession?.machineId === machine._id && legacySession.workspaceId === undefined;
    const prefix = workspaceId ? `workspace:${workspaceId}:machine:${machine._id}:` : `machine:${machine._id}:`;
    const record = {
      ...incoming, id: prefix + incoming.id,
      sessionId: reuseLegacy ? incoming.sessionId : prefix + incoming.sessionId,
    };
    const duplicate = await findEvent(record.id);
    if (duplicate) return 'accepted';
    if (reuseLegacy && (await findEvent(incoming.id))?.capture.sessionId === legacySession.id) return 'accepted';
    const session = reuseLegacy ? legacySession : await findSession(record.sessionId);
    if (session) {
      await ctx.db.patch('sessions', session._id, {
        startedAt: Math.min(session.startedAt, record.at),
        endedAt: record.kind === 'end' ? Math.max(record.at, session.endedAt ?? 0) : session.endedAt,
        repo: session.repo ?? record.repo, branch: session.branch ?? record.branch, folder: session.folder ?? record.folder,
      });
    } else {
      await ctx.db.insert('sessions', {
        userId, workspaceId, id: record.sessionId, repo: record.repo, branch: record.branch, folder: record.folder,
        machineId: machine._id, startedAt: record.at, endedAt: record.kind === 'end' ? record.at : undefined,
      });
    }
    // At most once a minute: every query that reads devices re-runs when this changes, and Devices shows it to the minute.
    if (Date.now() - (machine.lastSeenAt ?? 0) >= lastSeenEvery) await ctx.db.patch('machines', machine._id, { lastSeenAt: Date.now() });
    const scrub = (value: string | undefined) => value === undefined ? undefined : applyRedactionRules(value, settings.redactions);
    const action: Action | undefined = summary && record.tool ? {
      ...summary,
      title: applyRedactionRules(summary.title, settings.redactions),
      destination: applyRedactionRules(summary.destination, settings.redactions),
      id: record.id, sessionId: record.sessionId, at: record.at, tool: record.tool,
      result: record.result ?? 'ok', ...record.result === 'error' && record.resultUnsure && { resultUnsure: true },
      content: scrub(record.content), error: scrub(record.error), refs: record.refs,
      reviewRequested: mode === 'attention' ? true : undefined, agent: record.agent,
      ...record.secretTypes?.length ? { secretTypes: record.secretTypes } : {},
    } : undefined;
    if (action?.app === 'linear' && action.refs.parentId && !action.refs.issue) {
      const parentId = action.refs.parentId;
      const parent = await ctx.db.query('actions').withIndex('by_user_workspace_comment', (q) =>
        q.eq('userId', userId).eq('workspaceId', workspaceId).eq('app', 'linear').eq('refs.commentId', parentId)).first();
      if (parent?.refs.issue) {
        action.refs = { ...action.refs, issue: parent.refs.issue };
        action.destination = parent.refs.issue;
      }
    }
    const merged = action && await mergeCapturedMessage(ctx, { userId, workspaceId }, action, settings);
    if (action && !merged) {
      // The agent deleting a comment Reno captured is linked to it, in whichever order the two arrive.
      const deletion = await deletedBefore(ctx, { userId, workspaceId }, action);
      if (deletion) action.live = { state: 'deleted', by: 'agent', at: deletion.at, actionId: deletion.id };
      // A message Reno can look at later, for edits and deletes made outside it (inbox/lib/live.ts).
      const rowId = await ctx.db.insert('actions', { ...action, userId, workspaceId, liveWatch: firstLiveLook(action) });
      if (deletion) await ctx.db.patch('actions', deletion._id, { deletes: { actionId: action.id } });
      else await linkAgentDelete(ctx, { userId, workspaceId }, action, rowId, settings);
      const github = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
        q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'github')).unique();
      const readPullRequest = Boolean(github) && pullRequestTextMissing(action);
      // A comment on a Linear review is about a GitHub pull request. Its claims wait until Reno knows which one.
      if (github && action.refs.review && !action.refs.pr) {
        await markChecking(ctx, settings, { userId, workspaceId, actionId: action.id, item: action });
        await ctx.scheduler.runAfter(0, internal.inbox.comments.linkLinearReview, { userId, workspaceId, actionId: action.id, attempt: 0 });
      // A pull request with only its title captured: its claims are read once, with the description from GitHub.
      } else if (readPullRequest) await markChecking(ctx, settings, { userId, workspaceId, actionId: action.id, item: action });
      else await queueClaims(ctx, settings, { userId, workspaceId, actionId: action.id, item: action });
      if (readPullRequest) {
        await ctx.scheduler.runAfter(5_000, internal.capture.pullRequests.readText, { userId, workspaceId, actionId: action.id, attempt: 0 });
      }
      // A GitHub comment captured without its link or its text is filled in from GitHub, so the text, claims and Undo work.
      if (followUp(action) && github) {
        await ctx.scheduler.runAfter(5_000, internal.inbox.comments.locateGithubComment, { userId, workspaceId, actionId: action.id });
      }
      // A Linear reply to a comment Reno didn't record: Linear says which issue it's on.
      if (action.app === 'linear' && action.refs.parentId && !action.refs.issue) {
        const linear = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
          q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'linear')).unique();
        if (linear) await ctx.scheduler.runAfter(0, internal.capture.linearReplies.place, { userId, workspaceId, actionId: action.id });
      }
      // A review request whose call failed after it: GitHub says right away whether everyone named is asked now.
      if (action.resultUnsure && action.type === 'review_request' && github) {
        await ctx.scheduler.runAfter(2_000, internal.capture.reviewRequests.confirm, { userId, workspaceId, actionId: action.id });
      }
      // A write that worked may redo one that failed earlier in the session.
      await recordRedone(ctx, { userId, workspaceId }, action);
      // The same message the agent already posted here: linked to the first copy.
      await recordRepeat(ctx, { userId, workspaceId }, action, rowId);
      // Workflows hear of a failed write a minute later, so a quick redo, or GitHub's answer, comes first.
      await queueWorkflowEvent(ctx, { userId, workspaceId }, { type: 'action', actionId: action.id },
        action.result === 'error' ? { delay: failureGrace } : slackLookup(action) ? { delay: slackNamesGrace } : {});
    }
    if (merged?.missingBody && action && (action.app === 'github' || action.app === 'linear')) {
      await ctx.scheduler.runAfter(0, internal.inbox.comments.readCapturedEdit, { userId, workspaceId, actionId: merged.id, revision: action.id });
    }
    if (action && !merged?.stale && slackLookup(action)) {
      const slack = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
        q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'slack')).unique();
      if (slack) await ctx.scheduler.runAfter(0, internal.integrations.slackDirectory.resolveNames, {
        userId, workspaceId, actionId: merged?.id ?? action.id,
      });
    }
    await ctx.db.insert('events', {
      userId, workspaceId, id: record.id, capture: { ...record, command: undefined, content: undefined }, processed: true,
    });
    // Actions captured just before the session ended still land in its summary.
    if (record.kind === 'end') await queueWorkflowEvent(ctx, { userId, workspaceId }, { type: 'session', sessionId: record.sessionId }, { delay: 10_000 });
    return 'accepted';
  },
});

