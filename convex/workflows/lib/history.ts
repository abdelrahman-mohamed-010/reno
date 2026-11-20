// A run's history as people read it: one line per step, from the engine's step journal.
import { executionOrder, maxWait, waitDuration, type WorkflowDefinition } from '../../../packages/core/index';
import type { Answer, StepReply } from './runner';

/** The parts of the engine's step record the history reads. */
export type EngineStep = {
  name: string; startedAt: number; completedAt?: number;
  runResult?: { kind: 'success'; returnValue: unknown } | { kind: 'failed'; error: string } | { kind: 'canceled' };
};
export type StepStatus = 'done' | 'skipped' | 'failed' | 'waiting' | 'running' | 'canceled';
export type StepView = { nodeId: string; status: StepStatus; summary: string; ports: string[]; at: number; finishedAt?: number; until?: number };

// The names engine.ts and runner.ts give steps: `node:<id>#<attempt>`, `wait:<id>@<ms>`, `later:<id>#<attempt>`, and
// `answer:<id>` for the event an "Ask me first" waits on.
const pattern = /^(node|wait|later|answer):([\w:-]+?)(?:#(\d+))?(?:@(\d+))?$/;
const answered: Record<Answer['answer'], string> = { approved: 'You approved.', declined: 'You declined.', expired: 'No answer in time.' };
const unexpected = 'This step stopped unexpectedly. Reno skipped the steps after it.';
/** Steps report problems as replies; an engine-level failure is an unexpected error, so its text isn't shown. */
const failure = (error: string) => /^[^\n]{1,300}$/.test(error) && !/Uncaught|Server Error|Request ID/.test(error) ? error : unexpected;

/** `ended`: the run is over, so a step still waiting or running never finished. */
export function runHistory(definition: WorkflowDefinition, steps: EngineStep[], { ended = false } = {}): StepView[] {
  const views = new Map<string, StepView>();
  const nodes = new Map(definition.nodes.map((node) => [node.id, node]));
  for (const step of steps) {
    const match = pattern.exec(step.name);
    if (!match) continue;
    const [, kind, nodeId, , sleptMs] = match;
    const node = nodes.get(nodeId);
    if (!node) continue;
    const previous = views.get(nodeId);
    const at = previous?.at ?? step.startedAt;
    const set = (view: Omit<StepView, 'nodeId' | 'at'>) => views.set(nodeId, { nodeId, at, ...view });
    if (kind === 'wait' && node.type === 'logic.wait') {
      const until = step.startedAt + (sleptMs ? Number(sleptMs) : Math.min(waitDuration(node.settings), maxWait));
      if (step.runResult?.kind === 'canceled') set({ status: 'canceled', summary: 'Canceled while waiting.', ports: [] });
      else if (step.completedAt) set({ status: 'done', summary: 'Waited.', ports: ['main'], finishedAt: step.completedAt });
      else set({ status: 'waiting', summary: 'Waiting.', ports: [], until });
      continue;
    }
    if (kind === 'answer') {
      if (step.runResult?.kind === 'success') {
        const { answer } = step.runResult.returnValue as Answer;
        set({ status: 'done', summary: answered[answer], ports: [answer], finishedAt: step.completedAt });
      }
      continue;
    }
    if (kind === 'later') {
      if (step.runResult?.kind === 'canceled') set({ status: 'canceled', summary: 'Canceled.', ports: [] });
      continue;
    }
    if (!step.runResult) { set({ status: 'running', summary: previous?.status === 'waiting' ? previous.summary : 'Running.', ports: [] }); continue; }
    if (step.runResult.kind === 'canceled') { set({ status: 'canceled', summary: 'Canceled.', ports: [] }); continue; }
    if (step.runResult.kind === 'failed') { set({ status: 'failed', summary: failure(step.runResult.error), ports: [], finishedAt: step.completedAt }); continue; }
    const reply = step.runResult.returnValue as StepReply;
    if (reply.status === 'later' || reply.status === 'ask') set({ status: 'waiting', summary: reply.summary, ports: [], until: (step.completedAt ?? step.startedAt) + reply.waitMs });
    else set({ status: reply.status, summary: reply.summary, ports: reply.ports, finishedAt: step.completedAt });
  }
  const order = executionOrder(definition).map((node) => node.id);
  const shown = [...views.values()].map((view): StepView => ended && (view.status === 'waiting' || view.status === 'running')
    ? { nodeId: view.nodeId, at: view.at, status: 'canceled', summary: 'The run ended before this step finished.', ports: [] } : view);
  return shown.sort((a, b) => order.indexOf(a.nodeId) - order.indexOf(b.nodeId));
}
