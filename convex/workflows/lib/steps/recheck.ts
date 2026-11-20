// "Check again": runs the claim's checks that couldn't run before, waits for the result and continues on Changed,
// Same or Still checking. The new result starts no other workflow (no loops); this run is told instead.
import type { ActionCtx, MutationCtx, QueryCtx } from '../../../_generated/server';
import { internal } from '../../../_generated/api';
import { claimStateLabels } from '../../../../packages/core/index';
import { recheckStatement } from '../../../claims/lib/recheck';
import { done, later, type StepReply } from '../runner';
import type { ContextOf } from './context';

const poll = 2 * 60_000;
/** Two hours of checks every two minutes. */
const polls = 60;
const label = (state: keyof typeof claimStateLabels) => claimStateLabels[state].toLowerCase();

export async function startRecheck(ctx: MutationCtx, { run, subject }: ContextOf<'act.recheck'>): Promise<StepReply> {
  const claim = subject?.claim && await ctx.db.get('statements', subject.claim._id);
  if (!claim || claim.archivedAt) return done('The claim is no longer current, so Reno couldn’t check it again.', ['unknown']);
  if (run.event.type === 'claim' && claim.state !== run.event.state && claim.state !== 'checking') {
    return done(`It already changed: now ${label(claim.state)}, was ${label(run.event.state)}.`, ['changed']);
  }
  if (!await recheckStatement(ctx, claim)) return done('Checking again would give the same answer: nothing that stopped the check has changed.', ['same']);
  return later(poll, 'Checking the claim again.');
}

export async function recheckResult(ctx: QueryCtx, { run, subject }: ContextOf<'act.recheck'>, attempt: number): Promise<StepReply> {
  const claim = subject?.claim && await ctx.db.get('statements', subject.claim._id);
  if (!claim || claim.archivedAt) return done('The claim is no longer current.', ['unknown']);
  if (claim.state === 'checking') {
    return attempt < polls ? later(poll, 'Still checking the claim.') : done('Still checking after two hours. Reno stopped waiting.', ['unknown']);
  }
  const before = run.event.type === 'claim' ? run.event.state : undefined;
  if (before && before !== claim.state) return done(`Now ${label(claim.state)}, was ${label(before)}.`, ['changed']);
  return done(`Still ${label(claim.state)}.`, ['same']);
}

export async function runRecheckStep(ctx: ActionCtx, context: ContextOf<'act.recheck'>, attempt: number): Promise<StepReply> {
  const args = { runId: context.run._id, nodeId: context.node.id };
  return attempt === 0 ? ctx.runMutation(internal.workflows.steps.startRecheck, args)
    : ctx.runQuery(internal.workflows.steps.recheckResult, { ...args, attempt });
}
