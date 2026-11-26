// Reading claims: the AI lists the statements in a message the agent sent, and Reno keeps only what the text supports.
// See docs/claims.md.
import { v } from 'convex/values';
import { internalAction, internalMutation, internalQuery } from '../_generated/server';
import { internal } from '../_generated/api';
import {
  checkable, claimMode, claimNotes, claimSource, combine, firstRunAt, groundStatements, sentAt, shareSignature, textReferences, type Action, type ClaimCheck, type ClaimContext,
} from '../../packages/core/index';
import { githubCommentLocation, linearReviewLocation } from '../../packages/core/comments';
import { aiMonth } from '../../packages/core/index';
import { aiMonthlyLimit, aiSetup, limitReached } from '../model/ai';
import { decrypt, sha256 } from '../model/crypto';
import { loadSettings } from '../model/settings';
import { AiError, aiFailure, aiWait, extractionRequest, extractStatements, passingFailure } from './lib/reader';
import { wakeAfterChecks } from '../model/snooze';
import { currentClaims, queueClaims, refreshAction, schedule, scope } from './lib/queue';
import { claimCheck } from '../validators';
import { readLinearIssueLinks } from '../integrations/providers/linear';
import { queueWorkflowEvent } from '../workflows/lib/events';

const sessionActions = 50;

/** The working folder is context, not evidence of which repository a PR belongs to. */
function capturedPull(item: Action) {
  if (item.app === 'github') {
    const location = githubCommentLocation(item.refs.url);
    if (location?.parent === 'pull' && (!item.refs.pr || item.refs.pr === location.number)) return { repo: location.repo, pr: location.number };
  }
  if (item.app === 'linear' && linearReviewLocation(item.refs.review) && item.refs.repo && item.refs.pr) {
    return { repo: item.refs.repo, pr: item.refs.pr };
  }
}

export const extractionInput = internalQuery({
  args: { ...scope, actionId: v.string(), revision: v.optional(v.string()) },
  handler: async (ctx, { userId, workspaceId, actionId, revision }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId || !item.content || item.agentEdit?.revision !== revision) return null;
    const sessionId = item.agentEdit?.sessionId ?? item.sessionId;
    const [session, recent, settings] = await Promise.all([
      ctx.db.query('sessions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', sessionId)).unique(),
      ctx.db.query('actions').withIndex('by_user_workspace_session_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('sessionId', sessionId))
        .order('desc').take(sessionActions),
      loadSettings(ctx, { userId, workspaceId }),
    ]);
    const source = claimSource(item);
    if (!source || claimMode(settings) === 'skip') return null;
    if (await currentClaims(ctx, userId, actionId).first()) return null;
    const repo = session && session.workspaceId === workspaceId ? session.repo : undefined;
    const prs = new Map<string, { repo: string; pr: number }>();
    const issues = new Set<string>();
    const sentryIssues = new Set<string>();
    const repos = new Set<string>(repo ? [repo] : []);
    const opened = new Map<string, { repo: string; pr: number }>();
    const posts: string[] = [];
    for (const row of recent) {
      const rowRepo = row.refs.repo ?? repo;
      if (row.refs.repo) repos.add(row.refs.repo);
      const captured = capturedPull(row) ?? (row.app === 'github' && row.refs.repo && row.refs.pr ? { repo: row.refs.repo, pr: row.refs.pr } : undefined);
      const mentioned = row.result === 'ok' && row.content ? textReferences(row.content).prs : [];
      for (const pull of captured ? [captured, ...mentioned] : mentioned) prs.set(`${pull.repo.toLowerCase()}#${pull.pr}`, pull);
      if (row.result === 'ok' && row.app === 'github' && /^(?:pr_open|create_pull_request)$/.test(row.type) && row.refs.repo && row.refs.pr) {
        opened.set(`${row.refs.repo.toLowerCase()}#${row.refs.pr}`, { repo: row.refs.repo, pr: row.refs.pr });
      }
      if (row.app === 'sentry' && row.refs.issue) sentryIssues.add(row.refs.issue);
      else if (row.refs.issue && /^[A-Z][A-Z0-9]*-\d+$/i.test(row.refs.issue)) issues.add(row.refs.issue.toUpperCase());
      else if (row.refs.issue && rowRepo && /^#\d+$/.test(row.refs.issue)) issues.add(`${rowRepo}${row.refs.issue}`);
      if (row.id !== item.id && row.result === 'ok' && row.at <= item.at && ['slack', 'linear', 'github'].includes(row.app) && posts.length < 20) {
        posts.push(`${row.title}${row.refs.issue && !row.title.includes(row.refs.issue) ? ` (${row.refs.issue})` : ''}`);
      }
    }
    const parent = recent.find((row) => row.id !== item.id && row.content && (
      (item.app === 'slack' && item.refs.threadId && row.app === 'slack' && row.refs.messageId === item.refs.threadId) ||
      (item.app === 'linear' && item.refs.parentId && row.app === 'linear' && row.refs.commentId === item.refs.parentId)));
    const text = item.content;
    const subject = capturedPull(item);
    if (subject) prs.set(`${subject.repo.toLowerCase()}#${subject.pr}`, subject);
    const ownPr = opened.size === 1 ? [...opened.values()][0] : undefined;
    return {
      text, source: source.source, destination: item.destination, sessionId,
      linearIssue: item.app === 'linear' && /^[A-Z][A-Z0-9]*-\d+$/i.test(item.refs.issue ?? '') ? item.refs.issue : undefined,
      context: {
        text, repo, branch: session?.branch, prs: [...prs.values()], issues: [...issues], sentryIssues: [...sentryIssues], subject,
        ownPr, repos: [...repos],
      } satisfies ClaimContext,
      session: { repo, branch: session?.branch, ownPr: ownPr && `${ownPr.repo}#${ownPr.pr}`, posts: posts.reverse() },
      replyingTo: parent?.content?.slice(0, 1_500),
    };
  },
});

/**
 * Counts one AI call, or refuses it when the person used this month's calls. Usage is kept per workspace, so a team can
 * see its own later; the limit counts all of a person's workspaces together.
 */
export const reserveAi = internalMutation({
  args: scope,
  handler: async (ctx, { userId, workspaceId }): Promise<{ ok: true } | { ok: false; limit: number }> => {
    const month = aiMonth(Date.now());
    const rows = await ctx.db.query('aiUsage').withIndex('by_user_month', (q) => q.eq('userId', userId).eq('month', month)).take(500);
    const limit = aiMonthlyLimit();
    if (limit !== null && rows.reduce((sum, row) => sum + row.calls, 0) >= limit) return { ok: false, limit };
    const row = rows.find((item) => item.workspaceId === workspaceId);
    if (row) await ctx.db.patch('aiUsage', row._id, { calls: row.calls + 1 });
    else await ctx.db.insert('aiUsage', { userId, workspaceId, month, calls: 1, inputTokens: 0, outputTokens: 0 });
    return { ok: true };
  },
});

export const recordAiUsage = internalMutation({
  args: { ...scope, inputTokens: v.number(), outputTokens: v.number() },
  handler: async (ctx, { userId, workspaceId, inputTokens, outputTokens }) => {
    const month = aiMonth(Date.now());
    const rows = await ctx.db.query('aiUsage').withIndex('by_user_month', (q) => q.eq('userId', userId).eq('month', month)).take(500);
    const row = rows.find((item) => item.workspaceId === workspaceId);
    if (row) await ctx.db.patch('aiUsage', row._id, { inputTokens: row.inputTokens + inputTokens, outputTokens: row.outputTokens + outputTokens });
  },
});

export const clearChecking = internalMutation({
  args: { ...scope, actionId: v.string(), revision: v.optional(v.string()) },
  handler: async (ctx, { userId, workspaceId, actionId, revision }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (item && item.workspaceId === workspaceId && item.agentEdit?.revision === revision && item.claimNote === claimNotes.checking) {
      await ctx.db.patch('actions', item._id, { claimNote: undefined, claimRetry: undefined, ...await wakeAfterChecks(ctx, item) });
    }
  },
});

export const noteAction = internalMutation({
  args: { ...scope, actionId: v.string(), revision: v.optional(v.string()), note: v.optional(v.string()) },
  handler: async (ctx, { userId, workspaceId, actionId, revision, note }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (item && item.workspaceId === workspaceId && item.agentEdit?.revision === revision) {
      await ctx.db.patch('actions', item._id, { claimNote: note, claimRetry: undefined, ...await wakeAfterChecks(ctx, item) });
    }
  },
});

/** The read failed for a passing reason and is tried again later: the item says why, and when. */
export const noteRetry = internalMutation({
  args: { ...scope, actionId: v.string(), revision: v.optional(v.string()), at: v.number(), reason: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId, revision, at, reason }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (item && item.workspaceId === workspaceId && item.agentEdit?.revision === revision && item.claimNote === claimNotes.checking) {
      await ctx.db.patch('actions', item._id, { claimRetry: { at, reason } });
    }
  },
});

// When a provider is busy or limited for hours, a read keeps trying for about a day, waiting longer each time.
export const retryDelays = [1, 5, 15, 30, 60, 120, 240, 480, 480].map((minutes) => minutes * 60_000);

export const extract = internalAction({
  args: { ...scope, actionId: v.string(), revision: v.optional(v.string()), attempt: v.number() },
  handler: async (ctx, args): Promise<void> => {
    const { attempt, ...target } = args;
    const { userId, workspaceId, revision } = target;
    const input = await ctx.runQuery(internal.claims.reading.extractionInput, target);
    // Nothing to do (checks turned off meanwhile, or already checked): don't leave it saying “Checking…”.
    if (!input) { await ctx.runMutation(internal.claims.reading.clearChecking, target); return; }
    const note = (text?: string) => ctx.runMutation(internal.claims.reading.noteAction, { ...target, note: text });
    // The key may have been removed or changed since the message was queued.
    const setup = aiSetup('claims');
    if (!setup.ok) { await note(`Reno couldn’t read the claims: ${setup.problem}`); return; }
    const reserved = await ctx.runMutation(internal.claims.reading.reserveAi, { userId, workspaceId });
    if (!reserved.ok) {
      await note(`Claim checks are paused until next month: ${limitReached(reserved.limit)}.`);
      return;
    }
    let raw: unknown;
    const refs = textReferences(input.text);
    const context: ClaimContext = input.context;
    if (input.linearIssue && refs.numbers.some((pr) => !refs.prs.some((known) => known.pr === pr))) {
      try {
        const connection = await ctx.runQuery(internal.integrations.connections.get, { userId, workspaceId, provider: 'linear' });
        if (connection) {
          const links = await readLinearIssueLinks(await decrypt(connection.encryptedToken), input.linearIssue);
          context.relatedPrs = links.flatMap((url) => {
            const found = githubCommentLocation(url);
            return found?.parent === 'pull' && refs.numbers.includes(found.number) ? [{ pr: found.number, repo: found.repo }] : [];
          });
        }
      } catch { /* Unavailable attachments leave the pull request unresolved. */ }
    }
    try {
      const result = await extractStatements(extractionRequest(input), setup.config);
      raw = result.statements;
      await ctx.runMutation(internal.claims.reading.recordAiUsage, { userId, workspaceId, inputTokens: result.inputTokens, outputTokens: result.outputTokens });
    } catch (error) {
      if (!(error instanceof AiError)) console.error(`Claim extraction failed: ${error instanceof Error ? error.message : String(error)}`);
      const delay = passingFailure(error) ? retryDelays[attempt] : undefined;
      if (delay) {
        await ctx.scheduler.runAfter(delay, internal.claims.reading.extract, { ...args, attempt: attempt + 1 });
        await ctx.runMutation(internal.claims.reading.noteRetry, { ...target, at: Date.now() + delay, reason: aiWait(error, setup.config) });
        return;
      }
      await note(aiFailure(error, setup.config, attempt > 0));
      return;
    }
    const statements = groundStatements(raw, input.context);
    const shared = await Promise.all(statements.map((statement) => sha256(`${input.sessionId}\n${revision ? `${revision}\n` : ''}${shareSignature(statement.checks)}`)));
    await ctx.runMutation(internal.claims.reading.save, {
      ...target,
      statements: statements.map((statement, index) => ({ ...statement, shareKey: statement.checks.length ? shared[index] : `${shared[index]}:${index}` })),
    });
  },
});

export const save = internalMutation({
  args: {
    ...scope, actionId: v.string(), revision: v.optional(v.string()),
    statements: v.array(v.object({ quote: v.string(), meaning: v.string(), checks: v.array(claimCheck), shareKey: v.string() })),
  },
  handler: async (ctx, { userId, workspaceId, actionId, revision, statements }) => {
    const settings = await loadSettings(ctx, { userId, workspaceId });
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId || item.agentEdit?.revision !== revision) return;
    if (await currentClaims(ctx, userId, actionId).first()) return;
    const now = Date.now();
    // Claims are judged as of this moment: Slack's own time for the message when Reno has it.
    const at = sentAt(item);
    for (const [index, statement] of statements.entries()) {
      const checks = statement.checks.map((check) => ({ ...check, nextAt: firstRunAt(check as ClaimCheck, at, now) }));
      const { state, verified } = combine(checks as ClaimCheck[]);
      const claimId = await ctx.db.insert('statements', {
        userId, workspaceId, id: `${item.id}#${revision ? `${revision}:` : ''}${index}`, actionId: item.id, sessionId: item.sessionId, at,
        quote: statement.quote, meaning: statement.meaning, checks, state, verified, shareKey: statement.shareKey,
        history: [{ at: now, state }], generation: 0,
      });
      const job = await schedule(ctx, claimId, checks, 0);
      if (job) await ctx.db.patch('statements', claimId, { job });
      else await ctx.db.patch('statements', claimId, { closedAt: now });
      // A statement whose checks couldn't run settles right away, and workflows hear about it. One Reno has no way to check
      // isn't a result.
      if (state !== 'checking' && checkable(statement)) {
        await queueWorkflowEvent(ctx, { userId, workspaceId }, {
          type: 'claim', actionId: item.id, claimId: `${item.id}#${revision ? `${revision}:` : ''}${index}`, state, topic: statement.shareKey,
        });
      }
    }
    await refreshAction(ctx, item, settings);
  },
});

// A message still "Checking…" 40 to 50 minutes after it was sent, with no retry waiting, is read once more; the window
// matches the cron's interval, so each message is swept once.
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const stuckSince = now - 40 * 60_000;
    const recent = await ctx.db.query('actions').withIndex('by_at', (q) => q.gte('at', stuckSince - 10 * 60_000).lt('at', stuckSince)).take(500);
    const settings = new Map<string, Awaited<ReturnType<typeof loadSettings>>>();
    const setup = aiSetup('claims');
    let queued = 0;
    for (const item of recent) {
      if (queued >= 25) break;
      if (item.claimNote !== claimNotes.checking || item.claimRetry || (item.agentEdit?.at ?? item.at) > stuckSince) continue;
      if (await currentClaims(ctx, item.userId, item.id).first()) continue;
      // Without an AI key, or with claim checks turned off since, it won't be read: say why instead of "Checking…".
      if (!setup.ok) {
        await ctx.db.patch('actions', item._id, { claimNote: `Reno couldn’t read the claims: ${setup.problem}`, ...await wakeAfterChecks(ctx, item) });
        continue;
      }
      const key = `${item.userId}:${item.workspaceId ?? ''}`;
      if (!settings.has(key)) settings.set(key, await loadSettings(ctx, { userId: item.userId, workspaceId: item.workspaceId }));
      if (await queueClaims(ctx, settings.get(key)!, { userId: item.userId, workspaceId: item.workspaceId, actionId: item.id, item })) queued += 1;
      else await ctx.db.patch('actions', item._id, { claimNote: undefined, ...await wakeAfterChecks(ctx, item) });
    }
  },
});
