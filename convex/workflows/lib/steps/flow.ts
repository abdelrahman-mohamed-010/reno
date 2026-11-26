// Steps that steer the run itself: "Only once per…" lets the first run through, "Ask me first" waits for your answer,
// and "Stop" ends a branch or the whole run.
import type { MutationCtx } from '../../../_generated/server';
import { internal } from '../../../_generated/api';
import { eventActionId, maxWait, providerNames, waitDuration, type Provider } from '../../../../packages/core/index';
import { addWaiting } from '../runs';
import { done, type StepReply } from '../runner';
import type { ContextOf } from './context';

const hour = 3_600_000;

/** The question shown with Approve and Decline: the step's own, or one from the workflow's name. */
export const approvalQuestion = (question: string, workflowName: string) => question.trim() || `Go ahead with “${workflowName}”?`;

/**
 * Puts the question on the run, where the item's card, the Workflows page and the run history show it, and schedules
 * "No answer" for its deadline. The engine then waits for whichever comes first (engine.ts `sendAnswer`).
 */
export async function askApproval(ctx: MutationCtx, { run, node }: ContextOf<'logic.approval'>): Promise<StepReply> {
  const askedAt = Date.now();
  const until = askedAt + node.settings.hours * hour;
  const label = approvalQuestion(node.settings.question, run.workflowName);
  await addWaiting(ctx, run._id, { nodeId: node.id, kind: 'approval', label, until, actionId: eventActionId(run.event), state: 'waiting' });
  await ctx.scheduler.runAt(until, internal.workflows.steps.expireApproval, { runId: run._id, nodeId: node.id });
  return { status: 'ask', waitMs: until - askedAt, askedAt, summary: `Waiting for your answer: ${label}` };
}

/** What "Only once per…" compares runs by, and how to say it. Undefined when the event doesn't carry it. */
export function onceKey({ node, subject }: Pick<ContextOf<'logic.once'>, 'node' | 'subject'>) {
  const item = subject?.item;
  const repository = item?.refs.repo ?? subject?.claim?.checks.find((check) => check.args.repo)?.args.repo;
  switch (node.settings.per) {
    case 'workflow': return { key: 'workflow', label: 'this workflow' };
    case 'repository': return repository ? { key: `repository:${repository.toLowerCase()}`, label: repository } : undefined;
    case 'app': return item ? { key: `app:${item.app}`, label: item.app === 'database' ? 'databases' : item.app === 'operations' ? 'money and production' : providerNames[item.app as Provider] ?? 'other tools' } : undefined;
    case 'item': return item ? { key: `item:${item.id}`, label: 'this item' } : undefined;
  }
}

/**
 * "Only once per…": the first run for something in the window takes "First time" and starts the window; the rest take
 * "Again". Runs without the thing compared (an action with no repository) share one window of their own. Two runs at
 * the same moment can't both be first: they read and write the same mark, so Convex runs one after the other.
 */
export async function once(ctx: MutationCtx, context: ContextOf<'logic.once'>): Promise<StepReply> {
  const { run, node, scope } = context;
  const found = onceKey(context);
  const key = found?.key ?? `${node.settings.per}:none`;
  const label = found?.label ?? `actions without a ${node.settings.per === 'repository' ? 'repository' : node.settings.per}`;
  const window = Math.min(waitDuration(node.settings), maxWait);
  const now = Date.now();
  const mark = await ctx.db.query('workflowMarks').withIndex('by_workflow_node_key', (q) =>
    q.eq('workflowId', run.workflowId).eq('nodeId', node.id).eq('key', key)).first();
  if (mark && now - mark.at < window) return done(`Already went ahead for ${label} in the last ${period(node.settings)}, so this run took “Again”.`, ['repeat']);
  if (mark) await ctx.db.patch('workflowMarks', mark._id, { at: now });
  else await ctx.db.insert('workflowMarks', { userId: scope.userId, workspaceId: scope.workspaceId, workflowId: run.workflowId, nodeId: node.id, key, at: now });
  return done(`First time for ${label} in ${period(node.settings)}.`, ['first']);
}

const period = ({ amount, unit }: { amount: number; unit: 'minutes' | 'hours' | 'days' }) =>
  amount === 1 ? { minutes: 'a minute', hours: 'an hour', days: 'a day' }[unit] : `${amount} ${unit}`;

export async function stop(ctx: MutationCtx, { run, node }: ContextOf<'logic.stop'>): Promise<StepReply> {
  const reason = node.settings.reason.trim();
  if (node.settings.scope === 'branch') return done(reason ? `Ended this branch: ${reason}` : 'Ended this branch.', []);
  const name = node.name?.trim() || 'Stop';
  await ctx.db.patch('workflowRuns', run._id, { note: `Stopped at “${name}”${reason ? `: ${reason}` : '.'}` });
  return done(reason ? `Stopped the run: ${reason}` : 'Stopped the run. Steps still waiting on other branches won’t run.', []);
}
