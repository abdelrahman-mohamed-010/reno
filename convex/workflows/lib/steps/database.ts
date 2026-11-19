// Steps that only read or change Reno's own data: If, Filter and Mark.
import type { MutationCtx } from '../../../_generated/server';
import { evaluateCondition, flagReasons, quietHours, workflowFacts } from '../../../../packages/core/index';
import { loadSettings } from '../../../model/settings';
import { done, failed, skipped, type StepReply } from '../runner';
import { isNodeOf, type RunContext } from './context';

const gone = 'The item is no longer in Reno, so there was nothing to do.';

export async function runDatabaseStep(ctx: MutationCtx, context: RunContext): Promise<StepReply> {
  const { run, subject, scope } = context;
  if (isNodeOf(context, 'logic.if', 'logic.filter')) {
    const settings = await loadSettings(ctx, scope);
    const facts = workflowFacts({ item: subject?.item, claim: subject?.claim, quiet: quietHours(settings, Date.now()).quiet });
    const matched = evaluateCondition(context.node.settings.condition, facts);
    if (context.node.type === 'logic.if') return done(matched ? 'It matched, so the run took Yes.' : 'It didn’t match, so the run took No.', [matched ? 'true' : 'false']);
    return matched ? done('It matched, so the run continued.') : done('It didn’t match, so this branch stopped here.', []);
  }
  if (isNodeOf(context, 'act.mark')) {
    const item = subject?.item;
    if (!item) return skipped(gone);
    const current = await ctx.db.get('actions', item._id);
    if (!current) return skipped(gone);
    if (context.node.settings.as === 'attention') {
      if (current.workflowFlag?.workflowId === run.workflowId && !current.reviewed) return done('It was already in Needs attention.');
      await ctx.db.patch('actions', current._id, { workflowFlag: { workflowId: run.workflowId, name: run.workflowName, at: Date.now() }, reviewed: false });
      return done('Put it in Needs attention.');
    }
    if (current.reviewed) return done('It was already reviewed.');
    // A workflow never hides a problem Reno or your rules found: only its own flag can be cleared this way.
    const other = flagReasons(current).find((reason) => !(reason.by === 'workflow' && current.workflowFlag?.workflowId === run.workflowId));
    if (other) return skipped(`Left in Needs attention: ${other.message}`);
    await ctx.db.patch('actions', current._id, { reviewed: true });
    return done('Marked it reviewed.');
  }
  return failed('This step can’t run here.');
}
