// Running a saved workflow: which steps run, in what order, and which branch each one takes. The engine
// (workflows/engine.ts) gives it a way to run one step and to sleep; everything here is deterministic, so the engine
// can replay a run after a restart and get the same path.
import {
  executionOrder, isTrigger, maxWait, nodeSpecs, waitDuration, type WorkflowDefinition, type WorkflowNode,
} from '../../../packages/core/index';

/** What a step did: its status, the outputs it continues on, and a line for the run history. */
export type StepOutcome = { status: 'done' | 'skipped' | 'failed'; ports: string[]; summary: string };
/**
 * A step that can't finish yet (quiet hours, a cancel window, CI still running) asks to be run again later. "Ask me
 * first" waits for your answer instead, for up to `waitMs`; `askedAt` is when it asked.
 */
export type StepReply = StepOutcome
  | { status: 'later'; waitMs: number; summary: string }
  | { status: 'ask'; waitMs: number; askedAt: number; summary: string };
export type Answer = { answer: 'approved' | 'declined' | 'expired'; at: number };
export type RunSummary = { status: 'succeeded' | 'failed'; ran: number; failed: number };
export type RunIO = {
  execute(node: WorkflowNode, attempt: number): Promise<StepReply>;
  sleep(ms: number, name: string): Promise<void>;
  /** Resolves when you answer an "Ask me first", or when it expires (Reno sends "expired" at its deadline). */
  awaitAnswer(node: WorkflowNode): Promise<Answer>;
};

/** The most times a step asks to run later before Reno gives up on it. */
export const maxAttempts = 60;

export const stepName = (nodeId: string, attempt: number) => attempt ? `node:${nodeId}#${attempt}` : `node:${nodeId}`;
/** A Wait's sleep. Its length is in the name because the engine doesn't record it, and the history shows "until". */
export const waitName = (nodeId: string, ms: number) => `wait:${nodeId}@${ms}`;
export const laterName = (nodeId: string, attempt: number) => `later:${nodeId}#${attempt}`;
/** The engine event an "Ask me first" waits on. The history reads the answer from it. */
export const answerName = (nodeId: string) => `answer:${nodeId}`;

export const done = (summary: string, ports: string[] = ['main']): StepOutcome => ({ status: 'done', ports, summary });
export const skipped = (summary: string, ports: string[] = []): StepOutcome => ({ status: 'skipped', ports, summary });
export const failed = (summary: string): StepOutcome => ({ status: 'failed', ports: [], summary });
export const later = (waitMs: number, summary: string): StepReply => ({ status: 'later', waitMs: Math.max(1_000, Math.round(waitMs)), summary });

const message = (error: unknown) => {
  const data = error && typeof error === 'object' && 'data' in error ? (error as { data: unknown }).data : undefined;
  return typeof data === 'string' ? data : 'This step stopped unexpectedly. Reno skipped the steps after it.';
};

/**
 * A step set aside until a time: a Wait, a step that asked to run again later, or an "Ask me first" waiting for your
 * answer until `due` (`ask.from` is the run's time when it asked).
 */
type Parked = { node: WorkflowNode; due: number; attempt: number; ask?: { askedAt: number; from: number } };

/** "Stop" set to the whole run: nothing else in the run goes ahead. */
const stopsRun = (node: WorkflowNode) => node.type === 'logic.stop' && node.settings.scope === 'run';

/**
 * Runs each step reachable from the trigger at most once. A step's turn comes when every step before it has finished;
 * it runs when one of the connections into it was taken. A skipped or failed step takes none, so the steps that depend
 * only on it don't run, and a step where branches meet runs once.
 *
 * Steps that have to wait (a Wait, quiet hours, a cancel window, CI still running) are set aside until their time, and
 * the run carries on with the other branches meanwhile: one slow branch never holds up another, and waits on parallel
 * branches overlap. A Wait counts from when its branch reached it.
 *
 * Time is the sleeps the run asked for, not the clock, and ties go to the graph's execution order (top to bottom), so
 * a replay after a restart makes the same calls in the same order. The seconds a step takes to run aren't counted.
 *
 * "Ask me first" waits for an engine event: your answer, or "expired" at its deadline. Waiting on it pauses the run,
 * so it's taken when it's the earliest thing due; anything due before its deadline (a Wait, a cancel window) goes
 * first, and an answer given meanwhile is acted on right after. A "Stop" for the whole run drops everything still
 * waiting.
 */
export async function executeRun(definition: WorkflowDefinition, io: RunIO): Promise<RunSummary> {
  const order = executionOrder(definition);
  const rank = new Map(order.map((node, index) => [node.id, index]));
  const byId = new Map(order.map((node) => [node.id, node]));
  const edges = definition.edges.filter((edge) => byId.has(edge.source) && byId.has(edge.target));
  const waitingFor = new Map(order.map((node) => [node.id, edges.filter((edge) => edge.target === node.id).length]));
  const active = new Set<string>();
  const reachedAt = new Map<string, number>();
  const ready = order.filter((node) => waitingFor.get(node.id) === 0);
  const parked: Parked[] = [];
  const earlier = (a: WorkflowNode, b: WorkflowNode) => rank.get(a.id)! - rank.get(b.id)!;
  let now = 0;
  let ran = 0;
  let failures = 0;

  /** A step is done: the steps after it learn whether they were reached, and become ready once all their inputs are in. */
  const resolve = (node: WorkflowNode, ports: string[]) => {
    for (const edge of edges) {
      if (edge.source !== node.id) continue;
      if (ports.includes(edge.sourceHandle)) { active.add(edge.target); reachedAt.set(edge.target, now); }
      const left = waitingFor.get(edge.target)! - 1;
      waitingFor.set(edge.target, left);
      if (left === 0) ready.push(byId.get(edge.target)!);
    }
  };
  const finish = (node: WorkflowNode, outcome: StepOutcome) => {
    if (outcome.status === 'failed') failures += 1;
    resolve(node, outcome.ports);
    if (outcome.status === 'done' && stopsRun(node)) { ready.length = 0; parked.length = 0; }
  };
  const attempt = async (node: WorkflowNode, attempt: number) => {
    let reply: StepReply;
    try { reply = await io.execute(node, attempt); }
    catch (error) { reply = failed(message(error)); }
    if (reply.status === 'ask') {
      parked.push({ node, due: now + reply.waitMs, attempt: attempt + 1, ask: { askedAt: reply.askedAt, from: now } });
      return;
    }
    if (reply.status !== 'later') return finish(node, reply);
    if (attempt + 1 >= maxAttempts) return finish(node, failed('Reno stopped waiting for this step to finish.'));
    parked.push({ node, due: now + reply.waitMs, attempt: attempt + 1 });
  };

  while (ready.length || parked.length) {
    // Everything that can run now runs before time moves on.
    if (ready.length) {
      ready.sort(earlier);
      const node = ready.shift()!;
      if (isTrigger(node.type)) { resolve(node, ['main']); continue; }
      if (!active.has(node.id)) { resolve(node, []); continue; }
      ran += 1;
      if (node.type === 'logic.wait') {
        parked.push({ node, due: (reachedAt.get(node.id) ?? now) + Math.min(waitDuration(node.settings), maxWait), attempt: 0 });
      } else {
        await attempt(node, 0);
      }
      continue;
    }
    parked.sort((a, b) => a.due - b.due || earlier(a.node, b.node));
    const next = parked.shift()!;
    if (next.ask) {
      const { answer, at } = await io.awaitAnswer(next.node);
      // The answer came at `at`; in the run's time that's this long after it asked, never past the deadline.
      now = Math.max(now, next.ask.from + Math.min(next.due - next.ask.from, Math.max(0, at - next.ask.askedAt)));
      resolve(next.node, [answer]);
      continue;
    }
    if (next.node.type === 'logic.wait') {
      // A Wait always sleeps, at least a second, so the run history shows it.
      const ms = Math.max(1_000, next.due - now);
      await io.sleep(ms, waitName(next.node.id, ms));
      now += ms;
      resolve(next.node, ['main']);
      continue;
    }
    if (next.due > now) {
      await io.sleep(next.due - now, laterName(next.node.id, next.attempt));
      now = next.due;
    }
    await attempt(next.node, next.attempt);
  }
  return { status: failures ? 'failed' : 'succeeded', ran, failed: failures };
}

/** How the engine runs a node: as a database step or a provider call. Waits are sleeps; triggers don't run. */
export const runsAs = (node: WorkflowNode) => nodeSpecs[node.type].runs;
