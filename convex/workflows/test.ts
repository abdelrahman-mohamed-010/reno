// Testing a workflow before turning it on. Reno runs the workflow's own logic on a recent event, for real: If and
// Filter on the event's facts, checks that read GitHub and Sentry, the exact message a Slack or email step would send,
// and whether Undo or a correction would go ahead. Nothing changes: no message is sent, no item is marked, nothing is
// deleted or posted, no run is saved. Waits and cancel windows are skipped, and "Ask me first" takes the answer the
// person picked. The steps reuse the real step code (lib/steps), so a test can't drift from what a run does.
import { ConvexError, v } from 'convex/values';
import { action, internalMutation, internalQuery, query } from '../_generated/server';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import {
  claimStateLabels, evaluateCondition, flagReasons, isTrigger, maxWait, nodeSpecs, parseDefinition, quietHours, triggerMatches, waitDuration,
  webhookUrlProblem, workflowFacts, workflowNode, type WorkflowEvent, type WorkflowNode,
} from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { toAction } from '../model/actions';
import { loadSettings, workspaceRow } from '../model/settings';
import { workflowEvent, workspaceId } from '../validators';
import { limits, workspaceKey } from './lib/limits';
import { done, executeRun, failed, skipped, type Answer, type StepReply } from './lib/runner';
import { actionTitle, eventSubject, type Scope, type Subject } from './lib/subject';
import { readyToChange } from './lib/steps/changes';
import type { ContextOf, RunContext } from './lib/steps/context';
import { loadDeliveryData, loadEvidenceData, loadOutwardData } from './lib/steps/data';
import { emailMissing, previewDelivery } from './lib/steps/delivery';
import { checkEvidence } from './lib/steps/evidence';
import { approvalQuestion, onceKey } from './lib/steps/flow';
import { previewComment, previewGithubDraftPr, previewGithubRequestReview, previewWebhook, signWebhook } from './lib/steps/outward';

/** An event a test can run on: a recent action, claim or session. `matches`: whether the trigger would start for it. */
export type TestCandidate = { title: string; detail: string; at: number; event: WorkflowEvent; matches: boolean };
export type TestStep = { nodeId: string; status: 'done' | 'skipped' | 'failed' | 'waiting'; summary: string; preview?: string };
export type TestResult = { title: string; steps: TestStep[]; outcome: 'succeeded' | 'failed' };
const answers = v.union(v.literal('approved'), v.literal('declined'), v.literal('expired'));

/** Recent events for this trigger, the ones it would start for first. A schedule tests "now" (the client adds it). */
export const candidates = query({
  args: { workspaceId, trigger: v.any() },
  handler: async (ctx, { workspaceId, trigger: raw }): Promise<TestCandidate[]> => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const parsed = workflowNode.safeParse(raw);
    if (!parsed.success || !isTrigger(parsed.data.type)) return [];
    const trigger = parsed.data;
    const recent = (take: number) => ctx.db.query('actions').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId))
      .order('desc').take(take);
    const sorted = (list: TestCandidate[]) => list.sort((a, b) => Number(b.matches) - Number(a.matches) || b.at - a.at).slice(0, 15);
    const forAction = (row: Doc<'actions'>, event: WorkflowEvent): TestCandidate => ({
      title: actionTitle(row), detail: row.result === 'error' ? 'The call failed' : row.sessionId ? 'Captured action' : '', at: row.at, event,
      matches: triggerMatches(trigger, event, workflowFacts({ item: toAction(row), quiet: false })),
    });
    switch (nodeSpecs[trigger.type].event) {
      case 'action':
        return sorted((await recent(40)).map((row) => forAction(row, { type: 'action', actionId: row.id })));
      case 'sentry':
        return sorted((await recent(150)).filter((row) => row.sentryOutcome?.events).map((row) => forAction(row, { type: 'sentry', actionId: row.id })));
      case 'claim': {
        const rows = await ctx.db.query('statements').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId))
          .order('desc').take(60);
        return sorted(rows.filter((row) => row.state !== 'checking' && !row.archivedAt).map((row) => {
          const event: WorkflowEvent = { type: 'claim', actionId: row.actionId, claimId: row.id, state: row.state, topic: row.shareKey };
          return { title: `“${row.quote}”`, detail: claimStateLabels[row.state], at: row.at, event, matches: triggerMatches(trigger, event, { quietHours: false }) };
        }));
      }
      case 'session': {
        const rows = await ctx.db.query('sessions').withIndex('by_user_workspace_start', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId))
          .order('desc').take(15);
        return rows.map((row) => ({
          title: [row.repo ?? row.folder ?? 'A session', row.branch].filter(Boolean).join(' · '), detail: row.endedAt ? 'Ended' : 'Still going',
          at: row.startedAt, event: { type: 'session', sessionId: row.id }, matches: true,
        }));
      }
      default:
        return [];
    }
  },
});

/** A stand-in for the run a real event would start: the step code reads its event, definition and name. */
const testRun = (event: WorkflowEvent, definition: unknown, workflowName: string, workflowId?: Id<'workflows'>) => ({
  _id: 'test' as Id<'workflowRuns'>, _creationTime: 0, userId: '', workflowId: workflowId ?? ('test' as Id<'workflows'>), workflowName, event,
  eventKey: 'test', subject: { title: '' }, definition, status: 'running', at: Date.now(),
}) as unknown as Doc<'workflowRuns'>;

/** Everything the steps read, from the database, in one go: the event's subject, settings, connections and marks. */
export const context = internalQuery({
  args: { userId: v.string(), workspaceId, workflowId: v.optional(v.id('workflows')), workflowName: v.string(), definition: v.any(), event: workflowEvent },
  handler: async (ctx, { userId, workspaceId, workflowId, workflowName, definition: raw, event }) => {
    await assertWorkspace(ctx, userId, workspaceId);
    const parsed = parseDefinition(raw);
    if (!parsed.ok) throw new ConvexError(parsed.message);
    const scope: Scope = { userId, workspaceId };
    const subject = await eventSubject(ctx, scope, event);
    if (!subject) throw new ConvexError('That event is no longer in Reno. Pick another one.');
    const run = { ...testRun(event, raw, workflowName, workflowId), userId, workspaceId };
    // Whether each Undo or correction would go ahead, by the same checks a run makes when its cancel window ends.
    const changes: Record<string, { ok: boolean; summary: string }> = {};
    const marks: Record<string, number> = {};
    for (const node of parsed.definition.nodes) {
      if (node.type === 'act.undo' || node.type === 'act.correction') {
        const check = await readyToChange(ctx, { run, node, scope, subject } as ContextOf<'act.undo' | 'act.correction'>);
        const minutes = node.settings.cancelMinutes;
        changes[node.id] = check.ok ? { ok: true, summary: `Would wait ${minutes} minute${minutes === 1 ? '' : 's'} so you can cancel, then: ${check.label}` }
          : { ok: false, summary: `Would skip: ${check.outcome.summary}` };
      }
      if (node.type === 'logic.once' && workflowId) {
        const key = onceKey({ node, subject })?.key ?? `${node.settings.per}:none`;
        const mark = await ctx.db.query('workflowMarks').withIndex('by_workflow_node_key', (q) => q.eq('workflowId', workflowId).eq('nodeId', node.id).eq('key', key)).first();
        if (mark) marks[node.id] = mark.at;
      }
    }
    return {
      subject, settings: await loadSettings(ctx, scope), changes, marks,
      delivery: await loadDeliveryData(ctx, { userId, workspaceId, event }),
      evidence: await loadEvidenceData(ctx, { userId, workspaceId, event }),
      outward: await loadOutwardData(ctx, { userId, workspaceId, event }),
    };
  },
});

/** Test runs are limited per workspace: each one can read GitHub and Sentry. */
export const allow = internalMutation({
  args: { userId: v.string(), workspaceId },
  handler: async (ctx, { userId, workspaceId }) => (await limits.limit(ctx, 'workflowTests', { key: workspaceKey(userId, workspaceId) })).ok,
});

type Data = { subject: Subject; settings: Doc<'workspace'>['settings']; changes: Record<string, { ok: boolean; summary: string }>; marks: Record<string, number> };

/** What a step would do, without doing it. Mirrors each step's real logic (lib/steps) for everything that only reads. */
async function simulate(context: RunContext, data: Data, now: number): Promise<StepReply> {
  const { node, subject } = context;
  const item = subject?.item;
  switch (node.type) {
    case 'logic.if': case 'logic.filter': {
      const facts = workflowFacts({ item: item && toAction(item), claim: subject?.claim, quiet: quietHours(data.settings, now).quiet });
      const matched = evaluateCondition(node.settings.condition, facts);
      if (node.type === 'logic.if') return done(matched ? 'It matches, so the run would take Yes.' : 'It doesn’t match, so the run would take No.', [matched ? 'true' : 'false']);
      return matched ? done('It matches, so the run would continue.') : done('It doesn’t match, so this branch would stop here.', []);
    }
    case 'logic.once': {
      const found = onceKey({ node, subject });
      const last = data.marks[node.id];
      const label = found?.label ?? 'actions without one';
      return last !== undefined && now - last < Math.min(waitDuration(node.settings), maxWait)
        ? done(`Already went ahead for ${label} recently, so this would take “Again”.`, ['repeat'])
        : done(`First time for ${label} in this window, so this would take “First time”.`, ['first']);
    }
    case 'logic.approval':
      return { status: 'ask', waitMs: node.settings.hours * 3_600_000, askedAt: now, summary: approvalQuestion(node.settings.question, context.run.workflowName) };
    case 'logic.stop':
      return done(node.settings.scope === 'run' ? 'Would stop the whole run here.' : 'Would end this branch here.', []);
    case 'act.mark': {
      if (!item) return skipped('The item is no longer in Reno, so there would be nothing to mark.');
      if (node.settings.as === 'attention') return done('Would put it in Needs attention, with this workflow as the reason.');
      const other = flagReasons(toAction(item)).find((reason) => reason.by !== 'workflow');
      return other ? skipped(`Would leave it in Needs attention: ${other.message}`) : done('Would mark it reviewed.');
    }
    case 'act.undo': case 'act.correction': {
      const change = data.changes[node.id];
      return change?.ok ? done(change.summary) : skipped(change?.summary ?? 'Would skip.');
    }
    case 'act.recheck':
      return done('A real run checks the claim again here and continues on the result. The test takes “Same”.', ['same']);
    default:
      return failed('This step can’t be tested here.');
  }
}

/**
 * Runs the editor's current workflow (saved or not) on one event, changing nothing. `answer` is what "Ask me first"
 * gets. Returns each step in the order it would run, with what it would do and, for messages, their text.
 */
export const run = action({
  args: { workspaceId, workflowId: v.optional(v.id('workflows')), workflowName: v.string(), definition: v.any(), event: workflowEvent, answer: answers },
  handler: async (ctx, { workspaceId, workflowId, workflowName, definition: raw, event, answer }): Promise<TestResult> => {
    const userId = await requireUser(ctx);
    const parsed = parseDefinition(raw);
    if (!parsed.ok) throw new ConvexError(parsed.message);
    if (!await ctx.runMutation(internal.workflows.test.allow, { userId, workspaceId })) throw new ConvexError('You’ve done a lot of dry runs this hour. Try again in a few minutes.');
    const data = await ctx.runQuery(internal.workflows.test.context, { userId, workspaceId, workflowId, workflowName, definition: raw, event });
    const scope = { userId, workspaceId };
    const now = Date.now();
    const run = { ...testRun(event, raw, workflowName, workflowId), userId, workspaceId };
    const steps: TestStep[] = [];
    const findings: string[] = [];
    const record = (nodeId: string, status: TestStep['status'], summary: string, preview?: string) => steps.push({ nodeId, status, summary, preview });
    const contextOf = (node: WorkflowNode): RunContext => ({ run, node, scope, subject: data.subject });

    const summary = await executeRun(parsed.definition, {
      async execute(node): Promise<StepReply> {
        const context = contextOf(node);
        if (node.type === 'act.slack' || node.type === 'act.email') {
          const settings = node.settings;
          if (node.type === 'act.slack' && !node.settings.to) { record(node.id, 'failed', 'Choose where to send the message.'); return failed(''); }
          if (node.type === 'act.slack' && !data.delivery.slack) { record(node.id, 'failed', 'Slack isn’t connected in this workspace.'); return failed(''); }
          if (node.type === 'act.email' && !data.delivery.emailEnabled) { record(node.id, 'failed', emailMissing); return failed(''); }
          const preview = await previewDelivery(ctx, context as ContextOf<'act.slack' | 'act.email'>, { ...data.delivery, findings });
          if ('skipped' in preview) { record(node.id, 'skipped', `Would send nothing: ${preview.skipped}`); return skipped(''); }
          const quiet = settings.quietHours === 'wait' && quietHours(data.settings, now).quiet;
          const where = node.type === 'act.slack' ? `to ${node.settings.to!.name}` : 'to you by email';
          record(node.id, 'done', `Would send ${where}${quiet ? ' when quiet hours end' : ''}:`, preview.text);
          return done('');
        }
        if (node.type === 'act.webhook') {
          const preview = await previewWebhook(ctx, context as ContextOf<'act.webhook'>, { ...data.delivery, findings });
          if ('failed' in preview) { record(node.id, 'failed', preview.failed); return failed(''); }
          record(node.id, 'done', preview.summary, preview.preview);
          return done('');
        }
        if (node.type === 'act.comment') {
          const preview = await previewComment(ctx, context as ContextOf<'act.comment'>, { ...data.outward, findings });
          if ('failed' in preview) { record(node.id, 'failed', preview.failed); return failed(''); }
          if ('skipped' in preview) { record(node.id, 'skipped', `Would skip: ${preview.skipped}`); return skipped(''); }
          record(node.id, 'done', preview.summary, preview.preview);
          return done('');
        }
        if (node.type === 'act.github_request_review') {
          const preview = previewGithubRequestReview(context as ContextOf<'act.github_request_review'>, { ...data.outward, findings });
          if ('failed' in preview) { record(node.id, 'failed', preview.failed); return failed(''); }
          if ('skipped' in preview) { record(node.id, 'skipped', `Would skip: ${preview.skipped}`); return skipped(''); }
          record(node.id, 'done', preview.summary);
          return done('');
        }
        if (node.type === 'act.github_draft_pr') {
          const preview = previewGithubDraftPr(context as ContextOf<'act.github_draft_pr'>, { ...data.outward, findings });
          if ('failed' in preview) { record(node.id, 'failed', preview.failed); return failed(''); }
          if ('skipped' in preview) { record(node.id, 'skipped', `Would skip: ${preview.skipped}`); return skipped(''); }
          record(node.id, 'done', preview.summary, preview.preview);
          return done('');
        }
        if (node.type === 'ev.ci' || node.type === 'ev.pull_request' || node.type === 'ev.branch' || node.type === 'ev.sentry') {
          const reply = await checkEvidence(context as ContextOf<'ev.ci' | 'ev.pull_request' | 'ev.branch' | 'ev.sentry'>, data.evidence, 0);
          if (reply.status === 'later') { record(node.id, 'waiting', `${reply.summary} A real run keeps checking; the test stops this branch here.`); return skipped(''); }
          if (reply.status === 'done') findings.push(reply.summary);
          record(node.id, reply.status === 'ask' ? 'waiting' : reply.status, reply.summary);
          return reply;
        }
        const reply = await simulate(context, data, now);
        if (reply.status !== 'ask' && reply.status !== 'later') record(node.id, reply.status, reply.summary);
        return reply;
      },
      async sleep(ms, name) {
        const wait = /^wait:(.+)@\d+$/.exec(name);
        if (wait) record(wait[1], 'done', `Would wait ${duration(ms)}. The test went straight on.`);
      },
      async awaitAnswer(node): Promise<Answer> {
        const question = node.type === 'logic.approval' ? approvalQuestion(node.settings.question, workflowName) : '';
        const said = { approved: 'Approved', declined: 'Declined', expired: 'No answer' }[answer];
        record(node.id, 'done', `Would ask you “${question}” and wait for your answer. The dry run took “${said}”.`);
        return { answer, at: now };
      },
    });
    return { title: data.subject.title, steps, outcome: summary.status };
  },
});

function duration(ms: number) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} hour${hours === 1 ? '' : 's'}` : `${Math.round(hours / 24)} days`;
}

export const workspaceMeta = internalQuery({
  args: { userId: v.string(), workspaceId },
  handler: async (ctx, { userId, workspaceId }) => {
    await assertWorkspace(ctx, userId, workspaceId);
    const [row, workspace] = await Promise.all([
      workspaceRow(ctx, { userId, workspaceId }),
      workspaceId ? ctx.db.get('workspaces', workspaceId) : null,
    ]);
    return { name: workspace?.name ?? row?.personalName ?? 'Personal' };
  },
});

export type WebhookPingResult = {
  ok: boolean;
  status?: number;
  latencyMs: number;
  error?: string;
  signed: boolean;
};

/**
 * Sends a signed test event to a webhook URL, so the person can check their endpoint before a real event. Only the
 * status code comes back: never the response body, so a URL that reaches somewhere it shouldn't can't be read through it.
 */
export const pingWebhook = action({
  args: {
    workspaceId,
    url: v.string(),
    signingSecret: v.optional(v.string()),
    workflowName: v.optional(v.string()),
  },
  handler: async (ctx, { workspaceId, url: rawUrl, signingSecret, workflowName }): Promise<WebhookPingResult> => {
    const userId = await requireUser(ctx);
    const meta = await ctx.runQuery(internal.workflows.test.workspaceMeta, { userId, workspaceId });
    if (!(await ctx.runMutation(internal.workflows.test.allow, { userId, workspaceId }))) {
      throw new ConvexError('Too many test requests right now. Wait a moment and try again.');
    }
    const url = rawUrl.trim();
    const issue = webhookUrlProblem(url);
    if (issue) throw new ConvexError(issue);

    const now = Date.now();
    const timestamp = Math.floor(now / 1000);
    const secret = signingSecret?.trim() ?? '';
    const signed = Boolean(secret);
    const deliveryId = `test:${now}`;
    const payload = {
      version: '2026-01',
      event: 'test',
      sentAt: new Date(now).toISOString(),
      deliveryId,
      workspace: { name: meta.name },
      workflow: { name: workflowName?.trim() || 'Test ping' },
      summary: 'Test ping from Reno',
      message: 'Your webhook endpoint received this test event from Reno.',
    };
    const rawBody = JSON.stringify(payload);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'Reno-Workflows/1.0',
      'X-Reno-Event': 'test',
      'X-Reno-Delivery': deliveryId,
      'X-Reno-Timestamp': String(timestamp),
    };
    if (signed) {
      headers['X-Reno-Signature-256'] = await signWebhook(secret, timestamp, rawBody);
    }

    const started = Date.now();
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: rawBody,
        redirect: 'error',
        signal: AbortSignal.timeout(8_000),
      });
      const latencyMs = Math.max(1, Date.now() - started);
      await response.body?.cancel().catch(() => undefined);
      return {
        ok: response.ok,
        status: response.status,
        latencyMs,
        signed,
        ...(!response.ok ? { error: `Your endpoint answered HTTP ${response.status}.` } : {}),
      };
    } catch (error) {
      const latencyMs = Math.max(1, Date.now() - started);
      const isTimeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      return {
        ok: false,
        latencyMs,
        signed,
        error: isTimeout ? 'Your endpoint didn’t answer within 8 seconds.' : 'Reno couldn’t reach that URL. Check the address; redirects aren’t followed.',
      };
    }
  },
});
