// The runner and the run history, without the engine: which steps run, in what order, on which branch, and how
// the history reads the engine's step journal.
import { describe, expect, it } from 'vitest';
import { defaultNodeSettings, type NodeType, type WorkflowDefinition, type WorkflowNode } from '../packages/core/index';
import { done, executeRun, failed, later, maxAttempts, skipped, stepName, type Answer, type StepReply } from '../convex/workflows/lib/runner';
import { runHistory, type EngineStep } from '../convex/workflows/lib/history';

const hour = 3_600_000;
const node = (id: string, type: NodeType, settings: object = {}, x = 0, y = 0) =>
  ({ id, type, position: { x, y }, settings: { ...defaultNodeSettings(type), ...settings } }) as WorkflowNode;
const edge = (source: string, target: string, sourceHandle = 'main') => ({ id: `${source}-${sourceHandle}-${target}`, source, sourceHandle, target });
const graph = (nodes: WorkflowNode[], edges: ReturnType<typeof edge>[]): WorkflowDefinition => ({ version: 1, nodes, edges });

/** The clock time an "Ask me first" asked at, in these tests. */
const askedAt = 1_000_000;
const ask = (waitMs: number): StepReply => ({ status: 'ask', waitMs, askedAt, summary: 'Waiting for your answer.' });

/**
 * A fake engine: each step answers from `replies`, an "Ask me first" gets its answer from `answers` (`after` it was
 * asked), and every call, sleep and answer is recorded in order.
 */
function engine(replies: Record<string, (attempt: number) => StepReply>, answers: Record<string, { answer: Answer['answer']; after: number }> = {}) {
  const log: string[] = [];
  const asked = new Map<string, number>();
  let clock = 0;
  return {
    log,
    execute: async (step: WorkflowNode, attempt: number) => {
      log.push(`${stepName(step.id, attempt)} @${clock / hour}h`);
      const reply = replies[step.id];
      if (!reply) throw new Error(`No reply for ${step.id}`);
      const result = reply(attempt);
      if (result.status === 'ask') asked.set(step.id, clock);
      return result;
    },
    sleep: async (ms: number, name: string) => { log.push(`sleep ${name}`); clock += ms; },
    awaitAnswer: async (step: WorkflowNode) => {
      const { answer, after } = answers[step.id];
      log.push(`answer:${step.id} ${answer}`);
      clock = Math.max(clock, asked.get(step.id)! + after);
      return { answer, at: askedAt + after };
    },
  };
}

describe('the runner', () => {
  it('follows only the outputs a step took, and runs a step reached from two branches once', async () => {
    const definition = graph([
      node('t', 'trigger.action'), node('if', 'logic.if', {}, 200, 0),
      node('yes', 'act.mark', {}, 400, 0), node('no', 'act.email', {}, 400, 200),
      node('a', 'act.mark', {}, 400, 400), node('both', 'act.email', {}, 600, 200),
    ], [
      edge('t', 'if'), edge('if', 'yes', 'true'), edge('if', 'no', 'false'), edge('t', 'a'), edge('yes', 'both'), edge('a', 'both'),
    ]);
    const fake = engine({ if: () => done('Yes.', ['true']), yes: () => done('Marked.'), a: () => done('Marked.'), both: () => done('Sent.') });
    await expect(executeRun(definition, fake)).resolves.toEqual({ status: 'succeeded', ran: 4, failed: 0 });
    expect(fake.log).toEqual(['node:if @0h', 'node:yes @0h', 'node:a @0h', 'node:both @0h']);
  });

  it('stops the steps after a skipped or failed one, but not other branches, and reports the failure', async () => {
    const definition = graph([
      node('t', 'trigger.action'), node('x', 'act.slack', {}, 200, 0), node('after-x', 'act.mark', {}, 400, 0),
      node('s', 'logic.filter', {}, 200, 200), node('after-s', 'act.mark', {}, 400, 200), node('y', 'act.mark', {}, 200, 400),
    ], [edge('t', 'x'), edge('x', 'after-x'), edge('t', 's'), edge('s', 'after-s'), edge('t', 'y')]);
    const fake = engine({ x: () => failed('Slack isn’t connected.'), s: () => skipped('Didn’t match.'), y: () => done('Marked.') });
    await expect(executeRun(definition, fake)).resolves.toEqual({ status: 'failed', ran: 3, failed: 1 });
    expect(fake.log).toEqual(['node:x @0h', 'node:s @0h', 'node:y @0h']);
  });

  it('turns an error thrown by a step into a failed step', async () => {
    const definition = graph([node('t', 'trigger.action'), node('m', 'act.mark', {}, 200), node('after', 'act.email', {}, 400)], [edge('t', 'm'), edge('m', 'after')]);
    const fake = engine({});
    await expect(executeRun(definition, fake)).resolves.toEqual({ status: 'failed', ran: 1, failed: 1 });
    expect(fake.log).toEqual(['node:m @0h']);
  });

  it('runs a step again after the time it asks for, and gives up after the most attempts', async () => {
    const definition = graph([
      node('t', 'trigger.action'), node('ci', 'ev.ci', {}, 200, 0), node('next', 'act.mark', {}, 400, 0), node('stuck', 'ev.ci', {}, 200, 200), node('never', 'act.mark', {}, 400, 200),
    ], [edge('t', 'ci'), edge('ci', 'next', 'passed'), edge('t', 'stuck'), edge('stuck', 'never', 'passed')]);
    const fake = engine({
      ci: (attempt) => attempt < 2 ? later(hour / 2, 'CI is running.') : done('Passed.', ['passed']),
      next: () => done('Marked.'),
      stuck: () => later(60_000, 'Still running.'),
    });
    await expect(executeRun(definition, fake)).resolves.toEqual({ status: 'failed', ran: 3, failed: 1 });
    const calls = fake.log.filter((line) => line.startsWith('node:'));
    expect(calls.filter((line) => !line.startsWith('node:stuck'))).toEqual(['node:ci @0h', 'node:ci#1 @0.5h', 'node:ci#2 @1h', 'node:next @1h']);
    const stuck = calls.filter((line) => line.startsWith('node:stuck'));
    expect(stuck).toHaveLength(maxAttempts);
    expect(stuck.at(-1)).toBe(`node:stuck#${maxAttempts - 1} @${(maxAttempts - 1) * 60_000 / hour}h`);
    // The branches take turns: CI's second look comes between the other step's tries. At half past both are due, and
    // CI goes first because it's higher on the canvas.
    const half = calls.indexOf('node:ci#1 @0.5h');
    expect(calls.slice(half - 1, half + 2)).toEqual(['node:stuck#29 @0.48333333333333334h', 'node:ci#1 @0.5h', 'node:stuck#30 @0.5h']);
  });

  it('doesn’t hold up other branches while a step waits to run again', async () => {
    const definition = graph([
      node('t', 'trigger.action'), node('s', 'act.slack', {}, 200, 0), node('after', 'act.email', {}, 400, 0), node('m', 'act.mark', {}, 200, 200),
    ], [edge('t', 's'), edge('s', 'after'), edge('t', 'm')]);
    // The Slack step is in quiet hours for eight hours; marking the item happens right away.
    const fake = engine({ s: (attempt) => attempt ? done('Sent.') : later(8 * hour, 'Waiting until quiet hours end.'), after: () => done('Emailed.'), m: () => done('Marked.') });
    await expect(executeRun(definition, fake)).resolves.toEqual({ status: 'succeeded', ran: 3, failed: 0 });
    expect(fake.log).toEqual(['node:s @0h', 'node:m @0h', 'sleep later:s#1', 'node:s#1 @8h', 'node:after @8h']);
  });

  it('counts each wait from when its branch reached it, so waits on parallel branches overlap', async () => {
    const definition = graph([
      node('t', 'trigger.action'),
      node('one', 'logic.wait', { amount: 1, unit: 'days' }, 200, 0), node('a', 'act.mark', {}, 400, 0),
      node('two', 'logic.wait', { amount: 2, unit: 'days' }, 200, 200), node('b', 'act.mark', {}, 400, 200),
      node('now', 'act.email', {}, 200, 400),
      node('long', 'logic.wait', { amount: 30, unit: 'days' }, 200, 600), node('c', 'act.mark', {}, 400, 600),
    ], [edge('t', 'one'), edge('one', 'a'), edge('t', 'two'), edge('two', 'b'), edge('t', 'now'), edge('t', 'long'), edge('long', 'c')]);
    const fake = engine({ a: () => done('Marked.'), b: () => done('Marked.'), now: () => done('Sent.'), c: () => done('Marked.') });
    await executeRun(definition, fake);
    // Steps without a wait run first; "two" sleeps only the day left after "one"; a wait never goes past 7 days.
    expect(fake.log).toEqual([
      'node:now @0h', `sleep wait:one@${24 * hour}`, 'node:a @24h', `sleep wait:two@${24 * hour}`, 'node:b @48h',
      `sleep wait:long@${5 * 24 * hour}`, 'node:c @168h',
    ]);
  });

  it('takes the same path when the engine replays it', async () => {
    const definition = graph([
      node('t', 'trigger.action'), node('w', 'logic.wait', { amount: 2, unit: 'hours' }, 200, 0),
      node('ci', 'ev.ci', {}, 200, 200), node('m', 'act.mark', {}, 400, 100),
    ], [edge('t', 'w'), edge('t', 'ci'), edge('w', 'm'), edge('ci', 'm', 'failed')]);
    const replies = { ci: (attempt: number) => attempt ? done('Failed.', ['failed']) : later(3 * hour, 'Running.'), m: () => done('Marked.') };
    const first = engine(replies);
    const second = engine(replies);
    await executeRun(definition, first);
    await executeRun(definition, second);
    expect(second.log).toEqual(first.log);
    // The wait ends after its two hours while CI is still running; the step where both branches meet runs once CI is done.
    expect(first.log).toEqual(['node:ci @0h', `sleep wait:w@${2 * hour}`, 'sleep later:ci#1', 'node:ci#1 @3h', 'node:m @3h']);
  });
});

describe('Stop and Ask me first', () => {
  it('ends only its branch, or the whole run including steps still waiting', async () => {
    const branch = graph([node('t', 'trigger.action'), node('s', 'logic.stop', {}, 200, 0), node('m', 'act.mark', {}, 200, 200)], [edge('t', 's'), edge('t', 'm')]);
    const kept = engine({ s: () => done('Ended this branch.', []), m: () => done('Marked.') });
    await expect(executeRun(branch, kept)).resolves.toEqual({ status: 'succeeded', ran: 2, failed: 0 });
    expect(kept.log).toEqual(['node:s @0h', 'node:m @0h']);

    // The change waits in its 10-minute window; five minutes in, Stop ends the run, so it never happens.
    const whole = graph([
      node('t', 'trigger.claim_false'), node('undo', 'act.undo', {}, 200, 0), node('w', 'logic.wait', { amount: 5, unit: 'minutes' }, 200, 200),
      node('s', 'logic.stop', { scope: 'run' }, 400, 200), node('after', 'act.slack', {}, 400, 0),
    ], [edge('t', 'undo'), edge('undo', 'after'), edge('t', 'w'), edge('w', 's')]);
    const stopped = engine({ undo: () => later(10 * 60_000, 'Waiting 10 minutes so you can cancel.'), s: () => done('Stopped the run.', []), after: () => done('Sent.') });
    await expect(executeRun(whole, stopped)).resolves.toEqual({ status: 'succeeded', ran: 3, failed: 0 });
    expect(stopped.log).toEqual(['node:undo @0h', `sleep wait:w@${5 * 60_000}`, `node:s @${5 / 60}h`]);
  });

  it('waits for your answer and goes the way you answered, or “No answer” at the deadline', async () => {
    const definition = graph([
      node('t', 'trigger.claim_false'), node('ask', 'logic.approval', {}, 200, 0),
      node('yes', 'act.undo', {}, 400, -170), node('no', 'logic.stop', {}, 400, 0), node('late', 'act.slack', {}, 400, 170),
    ], [edge('t', 'ask'), edge('ask', 'yes', 'approved'), edge('ask', 'no', 'declined'), edge('ask', 'late', 'expired')]);
    const replies = { ask: () => ask(24 * hour), yes: () => done('Deleted.'), no: () => done('Ended this branch.', []), late: () => done('Sent.') };
    const approved = engine(replies, { ask: { answer: 'approved', after: 10 * 60_000 } });
    await executeRun(definition, approved);
    expect(approved.log).toEqual(['node:ask @0h', 'answer:ask approved', `node:yes @${10 / 60}h`]);
    const declined = engine(replies, { ask: { answer: 'declined', after: hour } });
    await executeRun(definition, declined);
    expect(declined.log).toEqual(['node:ask @0h', 'answer:ask declined', 'node:no @1h']);
    const expired = engine(replies, { ask: { answer: 'expired', after: 24 * hour } });
    await executeRun(definition, expired);
    expect(expired.log).toEqual(['node:ask @0h', 'answer:ask expired', 'node:late @24h']);
  });

  it('handles what’s due before the deadline first, then acts on an answer that came meanwhile', async () => {
    const definition = graph([
      node('t', 'trigger.claim_false'), node('ask', 'logic.approval', {}, 200, 0), node('yes', 'act.undo', {}, 400, 0),
      node('w', 'logic.wait', { amount: 1, unit: 'hours' }, 200, 200), node('m', 'act.mark', {}, 400, 200),
    ], [edge('t', 'ask'), edge('ask', 'yes', 'approved'), edge('t', 'w'), edge('w', 'm')]);
    // You answer five minutes in; the hour-long Wait on the other branch was due first.
    const fake = engine({ ask: () => ask(24 * hour), yes: () => done('Deleted.'), m: () => done('Marked.') }, { ask: { answer: 'approved', after: 5 * 60_000 } });
    await executeRun(definition, fake);
    expect(fake.log).toEqual(['node:ask @0h', `sleep wait:w@${hour}`, 'node:m @1h', 'answer:ask approved', 'node:yes @1h']);
  });
});

describe('the run history', () => {
  const definition = graph([
    node('t', 'trigger.action'), node('w', 'logic.wait', { amount: 1, unit: 'hours' }, 200, 0),
    node('s', 'act.slack', {}, 400, 0), node('m', 'act.mark', {}, 200, 200), node('x', 'act.email', {}, 400, 200),
  ], [edge('t', 'w'), edge('w', 's'), edge('t', 'm'), edge('m', 'x')]);
  const ok = (reply: StepReply) => ({ kind: 'success' as const, returnValue: reply });

  it('shows one line per step, in the order steps run, with waits and retries folded in', () => {
    const steps: EngineStep[] = [
      { name: 'plan', startedAt: 0, completedAt: 1, runResult: ok(done('ignored')) },
      { name: 'node:m', startedAt: 10, completedAt: 20, runResult: ok(done('Put it in Needs attention.')) },
      { name: 'node:x', startedAt: 30, completedAt: 40, runResult: { kind: 'failed', error: 'Uncaught Error: boom\n    at handler (steps.ts:1:1)' } },
      { name: `wait:w@${hour}`, startedAt: 50, completedAt: 50 + hour },
      { name: 'node:s', startedAt: 60 + hour, completedAt: 70 + hour, runResult: ok(later(5 * 60_000, 'Waiting for quiet hours to end.')) },
      { name: 'later:s#1', startedAt: 70 + hour },
    ];
    expect(runHistory(definition, steps)).toEqual([
      { nodeId: 'm', at: 10, status: 'done', summary: 'Put it in Needs attention.', ports: ['main'], finishedAt: 20 },
      { nodeId: 'x', at: 30, status: 'failed', summary: 'This step stopped unexpectedly. Reno skipped the steps after it.', ports: [], finishedAt: 40 },
      { nodeId: 'w', at: 50, status: 'done', summary: 'Waited.', ports: ['main'], finishedAt: 50 + hour },
      { nodeId: 's', at: 60 + hour, status: 'waiting', summary: 'Waiting for quiet hours to end.', ports: [], until: 70 + hour + 5 * 60_000 },
    ]);
  });

  it('shows how long a wait has left, then the step running again, then its result', () => {
    const waiting = runHistory(definition, [{ name: 'wait:w@1000', startedAt: 5 }]);
    expect(waiting).toEqual([{ nodeId: 'w', at: 5, status: 'waiting', summary: 'Waiting.', ports: [], until: 1005 }]);
    const steps: EngineStep[] = [
      { name: 'node:s', startedAt: 0, completedAt: 1, runResult: ok(later(1000, 'Waiting for quiet hours to end.')) },
      { name: 'later:s#1', startedAt: 1, completedAt: 1001 },
      { name: 'node:s#1', startedAt: 1001 },
    ];
    expect(runHistory(definition, steps)).toEqual([{ nodeId: 's', at: 0, status: 'running', summary: 'Waiting for quiet hours to end.', ports: [] }]);
    steps[2] = { ...steps[2], completedAt: 1002, runResult: ok(done('Sent to #agent-alerts.')) };
    expect(runHistory(definition, steps)).toEqual([{ nodeId: 's', at: 0, status: 'done', summary: 'Sent to #agent-alerts.', ports: ['main'], finishedAt: 1002 }]);
  });

  it('shows a question while it waits, then your answer, and closes steps a finished run never got to', () => {
    const asking = graph([node('t', 'trigger.claim_false'), node('ask', 'logic.approval', {}, 200, 0), node('u', 'act.undo', {}, 400, 0)],
      [edge('t', 'ask'), edge('ask', 'u', 'approved')]);
    const steps: EngineStep[] = [
      { name: 'node:ask', startedAt: 0, completedAt: 5, runResult: ok(ask(hour)) },
      { name: 'answer:ask', startedAt: 5 },
    ];
    expect(runHistory(asking, steps)).toEqual([{ nodeId: 'ask', at: 0, status: 'waiting', summary: 'Waiting for your answer.', ports: [], until: 5 + hour }]);
    steps[1] = { ...steps[1], completedAt: 600, runResult: ok({ answer: 'approved', at: 600 } as never) };
    steps.push({ name: 'node:u', startedAt: 601, completedAt: 602, runResult: ok(later(120_000, 'Waiting 2 minutes so you can cancel.')) });
    expect(runHistory(asking, steps).map(({ nodeId, status, summary, ports }) => [nodeId, status, summary, ports])).toEqual([
      ['ask', 'done', 'You approved.', ['approved']], ['u', 'waiting', 'Waiting 2 minutes so you can cancel.', []],
    ]);
    // The run was stopped while the change waited: it never happened.
    expect(runHistory(asking, steps, { ended: true })[1]).toEqual({ nodeId: 'u', at: 601, status: 'canceled', summary: 'The run ended before this step finished.', ports: [] });
  });

  it('marks steps canceled, and ignores steps it doesn’t know', () => {
    const steps: EngineStep[] = [
      { name: 'wait:w@3600000', startedAt: 0, runResult: { kind: 'canceled' } },
      { name: 'node:gone', startedAt: 0, completedAt: 1, runResult: ok(done('Old step.')) },
      { name: 'something-else', startedAt: 0 },
      { name: 'node:m', startedAt: 2, completedAt: 3, runResult: { kind: 'failed', error: 'GitHub didn’t answer.' } },
    ];
    expect(runHistory(definition, steps).map(({ nodeId, status, summary }) => [nodeId, status, summary])).toEqual([
      ['m', 'failed', 'GitHub didn’t answer.'], ['w', 'canceled', 'Canceled while waiting.'],
    ]);
  });
});
