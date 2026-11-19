// Reading claims: the AI lists the statements in a message the agent sent, and Reno keeps only what the text supports.
// See docs/claims.md.
import { v } from 'convex/values';
import { internalAction, internalMutation, internalQuery, env } from '../_generated/server';
import { internal } from '../_generated/api';
import { claimMode, claimNotes, claimSource, combine, firstRunAt, groundStatements, redact, shareSignature, textReferences, type Action, type ClaimCheck, type ClaimContext } from '../../packages/core/index';
import { githubCommentLocation, linearReviewLocation } from '../../packages/core/comments';
import { decrypt, sha256 } from '../model/crypto';
import { loadSettings } from '../model/settings';
import { AiError, aiFailure, extractStatements } from './lib/reader';
import { currentClaims, refreshAction, schedule, scope } from './lib/queue';
import { claimCheck } from '../validators';
import { readLinearIssueLinks } from '../integrations/providers/linear';
import { queueWorkflowEvent } from '../workflows/lib/events';

const monthlyCalls = () => Math.max(1, Number(env.RENO_AI_MONTHLY_CALLS) || 1_000);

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
    for (const row of recent) {
      const rowRepo = row.refs.repo ?? repo;
      const captured = capturedPull(row);
      const mentioned = row.result === 'ok' && row.content ? textReferences(row.content).prs : [];
      for (const pull of captured ? [captured, ...mentioned] : mentioned) prs.set(`${pull.repo.toLowerCase()}#${pull.pr}`, pull);
      if (row.app === 'sentry' && row.refs.issue) sentryIssues.add(row.refs.issue);
      else if (row.refs.issue && /^[A-Z][A-Z0-9]*-\d+$/i.test(row.refs.issue)) issues.add(row.refs.issue.toUpperCase());
      else if (row.refs.issue && rowRepo && /^#\d+$/.test(row.refs.issue)) issues.add(`${rowRepo}${row.refs.issue}`);
    }
    const text = item.content;
    const subject = capturedPull(item);
    if (subject) prs.set(`${subject.repo.toLowerCase()}#${subject.pr}`, subject);
    return {
      text, source: source.source, destination: item.destination, sessionId,
      linearIssue: item.app === 'linear' && /^[A-Z][A-Z0-9]*-\d+$/i.test(item.refs.issue ?? '') ? item.refs.issue : undefined,
      context: { text, repo, prs: [...prs.values()], issues: [...issues], sentryIssues: [...sentryIssues], subject } satisfies ClaimContext,
      session: { repo, branch: session?.branch },
    };
  },
});

export const reserveAi = internalMutation({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    const month = new Date().toISOString().slice(0, 7);
    const row = await ctx.db.query('aiUsage').withIndex('by_user_month', (q) => q.eq('userId', userId).eq('month', month)).unique();
    if ((row?.calls ?? 0) >= monthlyCalls()) return false;
    if (row) await ctx.db.patch('aiUsage', row._id, { calls: row.calls + 1 });
    else await ctx.db.insert('aiUsage', { userId, month, calls: 1, inputTokens: 0, outputTokens: 0 });
    return true;
  },
});

export const recordAiUsage = internalMutation({
  args: { userId: v.string(), inputTokens: v.number(), outputTokens: v.number() },
  handler: async (ctx, { userId, inputTokens, outputTokens }) => {
    const month = new Date().toISOString().slice(0, 7);
    const row = await ctx.db.query('aiUsage').withIndex('by_user_month', (q) => q.eq('userId', userId).eq('month', month)).unique();
    if (row) await ctx.db.patch('aiUsage', row._id, { inputTokens: row.inputTokens + inputTokens, outputTokens: row.outputTokens + outputTokens });
  },
});

export const clearChecking = internalMutation({
  args: { ...scope, actionId: v.string(), revision: v.optional(v.string()) },
  handler: async (ctx, { userId, workspaceId, actionId, revision }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (item && item.workspaceId === workspaceId && item.agentEdit?.revision === revision && item.claimNote === claimNotes.checking) {
      await ctx.db.patch('actions', item._id, { claimNote: undefined });
    }
  },
});

export const noteAction = internalMutation({
  args: { ...scope, actionId: v.string(), revision: v.optional(v.string()), note: v.optional(v.string()) },
  handler: async (ctx, { userId, workspaceId, actionId, revision, note }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (item && item.workspaceId === workspaceId && item.agentEdit?.revision === revision) await ctx.db.patch('actions', item._id, { claimNote: note });
  },
});

export const extract = internalAction({
  args: { ...scope, actionId: v.string(), revision: v.optional(v.string()), attempt: v.number() },
  handler: async (ctx, args): Promise<void> => {
    const { attempt, ...target } = args;
    const { userId, workspaceId, revision } = target;
    const input = await ctx.runQuery(internal.claims.reading.extractionInput, target);
    // Nothing to do (checks turned off meanwhile, or already checked): don't leave it saying “Checking…”.
    if (!input) { await ctx.runMutation(internal.claims.reading.clearChecking, target); return; }
    const note = (text?: string) => ctx.runMutation(internal.claims.reading.noteAction, { ...target, note: text });
    if (!await ctx.runMutation(internal.claims.reading.reserveAi, { userId })) {
      await note('Claim checks are paused for this month.');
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
      const result = await extractStatements({
        source: input.source, destination: input.destination, text: redact(input.text).slice(0, 5000),
        session: {
          repo: input.session.repo, branch: input.session.branch, issues: input.context.issues, sentryIssues: input.context.sentryIssues,
          postedOn: input.context.subject && `${input.context.subject.repo}#${input.context.subject.pr}`,
          pullRequests: [...context.prs, ...(context.relatedPrs ?? [])].map(({ repo, pr }) => `${repo}#${pr}`),
        },
      });
      raw = result.statements;
      await ctx.runMutation(internal.claims.reading.recordAiUsage, { userId, inputTokens: result.inputTokens, outputTokens: result.outputTokens });
    } catch (error) {
      if (!(error instanceof AiError)) console.error(`Claim extraction failed: ${error instanceof Error ? error.message : String(error)}`);
      const retryable = !(error instanceof AiError) || error.status === 429 || error.status >= 500;
      if (retryable && attempt < 2) {
        await ctx.scheduler.runAfter(60_000 * 2 ** attempt, internal.claims.reading.extract, { ...args, attempt: attempt + 1 });
        return;
      }
      await note(aiFailure(error));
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
    const at = item.agentEdit?.at ?? item.at;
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
      // A statement Reno can't check at all settles right away; workflows hear about it like any other result.
      if (state !== 'checking') {
        await queueWorkflowEvent(ctx, { userId, workspaceId }, {
          type: 'claim', actionId: item.id, claimId: `${item.id}#${revision ? `${revision}:` : ''}${index}`, state, topic: statement.shareKey,
        });
      }
    }
    await refreshAction(ctx, item, settings);
  },
});
