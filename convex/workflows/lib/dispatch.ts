// Turning an event into runs: find the workspace's workflows for its trigger, check each trigger's settings, and start
// a run once per event. Rate-limited per workflow.
import type { MutationCtx } from '../../_generated/server';
import type { Doc } from '../../_generated/dataModel';
import {
  eventActionId, eventKey, nodeSpecs, nodeTypes, parseDefinition, quietHours, triggerMatches, triggerNode, workflowFacts,
  type EventType, type NodeType, type WorkflowEvent, type WorkflowFacts,
} from '../../../packages/core/index';
import { loadSettings } from '../../model/settings';
import { startEngine } from '../engine';
import { limits, runLimit } from './limits';
import { eventSubject, type Scope, type Subject } from './subject';

/** The trigger types each event starts. */
export const eventTriggers = Object.fromEntries((['action', 'claim', 'sentry', 'session', 'schedule'] satisfies EventType[]).map((event) =>
  [event, nodeTypes.filter((type) => nodeSpecs[type].event === event)])) as Record<EventType, NodeType[]>;

/** The workspace's turned-on workflows that start with one of these triggers. */
export async function enabledWorkflows(ctx: MutationCtx, { userId, workspaceId }: Scope, triggers: NodeType[], limit = 50) {
  const found: Doc<'workflows'>[] = [];
  for (const trigger of triggers) {
    found.push(...await ctx.db.query('workflows').withIndex('by_user_workspace_trigger', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('enabled', true).eq('trigger', trigger)).take(limit));
  }
  return found;
}

/**
 * Starts a workflow for an event when its trigger matches. Each workflow runs once per event: a second event with the
 * same key (the same claim reaching the same result again) is ignored. Returns the run, or null when it didn't run.
 */
export async function startRun(ctx: MutationCtx, workflow: Doc<'workflows'>, event: WorkflowEvent, facts: WorkflowFacts, subject: Subject) {
  const parsed = parseDefinition(workflow.definition);
  if (!workflow.enabled || !parsed.ok) return null;
  const trigger = triggerNode(parsed.definition);
  if (!trigger || !triggerMatches(trigger, event, facts)) return null;
  const key = eventKey(event);
  if (await ctx.db.query('workflowRuns').withIndex('by_workflow_event', (q) => q.eq('workflowId', workflow._id).eq('eventKey', key)).first()) return null;
  const at = Date.now();
  const base = {
    userId: workflow.userId, workspaceId: workflow.workspaceId, workflowId: workflow._id, workflowName: workflow.name, event, eventKey: key,
    subject: { title: subject.title, actionId: eventActionId(event), sessionId: event.type === 'session' ? event.sessionId : undefined },
    definition: workflow.definition, at,
  };
  const allowed = await limits.limit(ctx, 'workflowRuns', { key: workflow._id });
  if (!allowed.ok) {
    const runId = await ctx.db.insert('workflowRuns', {
      ...base, status: 'skipped', finishedAt: at, note: `Skipped: this workflow already ran ${runLimit} times in the last hour.`,
    });
    await ctx.db.patch('workflows', workflow._id, { lastRun: { at, status: 'skipped' } });
    return runId;
  }
  const runId = await ctx.db.insert('workflowRuns', { ...base, status: 'running' });
  await ctx.db.patch('workflowRuns', runId, { engineId: await startEngine(ctx, runId) });
  await ctx.db.patch('workflows', workflow._id, { lastRun: { at, status: 'running' } });
  return runId;
}

/** The facts a trigger checks, from the event's subject. */
export async function eventFacts(ctx: MutationCtx, scope: Scope, subject: Subject): Promise<WorkflowFacts> {
  const settings = await loadSettings(ctx, scope);
  return workflowFacts({ item: subject.item, claim: subject.claim, quiet: quietHours(settings, Date.now()).quiet });
}

/** Starts every matching workflow for an event. Nothing starts while workflows are paused in Workflow settings. */
export async function dispatchEvent(ctx: MutationCtx, scope: Scope, event: WorkflowEvent, only?: Doc<'workflows'>) {
  if ((await loadSettings(ctx, scope)).workflowsPaused) return [];
  const subject = await eventSubject(ctx, scope, event);
  if (!subject) return [];
  const facts = await eventFacts(ctx, scope, subject);
  const workflows = only ? [only] : await enabledWorkflows(ctx, scope, eventTriggers[event.type]);
  const runs = [];
  for (const workflow of workflows) {
    const run = await startRun(ctx, workflow, event, facts, subject);
    if (run) runs.push(run);
  }
  return runs;
}
