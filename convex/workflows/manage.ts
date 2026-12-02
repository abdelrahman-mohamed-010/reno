// Workflows: the list, one workflow for the editor, creating (blank or from a template), saving, renaming, turning on and off,
// duplicating and deleting. A definition is checked with the shared zod schema on every save.
import { ConvexError, v } from 'convex/values';
import { internalMutation, mutation, query, type MutationCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import {
  checkWorkflow, emptyDefinition, executionOrder, findTemplate, isTimeZone, parseDefinition, workflowName,
  type NodeType, type WorkflowDefinition,
} from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { loadSettings } from '../model/settings';
import { workflowDefinition, workspaceId } from '../validators';
import { maxChats, removeBuild } from './builder';
import { cancelEngine, cleanupEngine } from './engine';
import { ensureMigrated } from './lib/migration';
import { syncSchedule } from './lib/schedule';
import { insertWorkflow, ownWorkflow, readinessContext, triggerType } from './lib/workflow';
import type { Scope } from './lib/subject';

const maxWorkflows = 50;

export type WorkflowSummary = {
  id: Id<'workflows'>; name: string; enabled: boolean; steps: NodeType[]; problems: number;
  lastRun?: Doc<'workflows'>['lastRun']; updatedAt: number;
  /** Runs since the `since` asked for (the Workflows page asks for 7 days). `more`: there were more than Reno counted. */
  recentRuns?: { total: number; failed: number; more?: boolean };
};

async function load(ctx: MutationCtx, scope: Scope, id: Id<'workflows'>) {
  const workflow = ownWorkflow(await ctx.db.get('workflows', id), scope);
  if (!workflow) throw new ConvexError('This workflow is unavailable. It may have been deleted.');
  return workflow;
}

function parsed(definition: unknown): WorkflowDefinition {
  const result = parseDefinition(definition);
  if (!result.ok) throw new ConvexError(result.message);
  return result.definition;
}

/** Stops the workflow's unfinished runs, including changes still in their cancel window. */
async function cancelRuns(ctx: MutationCtx, workflowId: Id<'workflows'>, note: string) {
  const running = await ctx.db.query('workflowRuns').withIndex('by_workflow_status', (q) => q.eq('workflowId', workflowId).eq('status', 'running')).take(100);
  for (const run of running) {
    if (run.waiting?.some((entry) => entry.state === 'running')) continue;
    if (run.engineId) await cancelEngine(ctx, run.engineId);
    await ctx.db.patch('workflowRuns', run._id, { status: 'canceled', note, waiting: undefined, pendingAction: undefined });
  }
}

/** Makes sure the workspace's old notification settings became workflows before the page shows them. */
export const prepare = mutation({
  args: { workspaceId },
  handler: async (ctx, { workspaceId }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    await ensureMigrated(ctx, { userId, workspaceId });
  },
});

/** At most this many recent runs are counted for the cards. */
const countedRuns = 500;

export const list = query({
  // `since`: count each workflow's runs from then on (the page passes it, rounded to the hour, so the query stays cached).
  args: { workspaceId, since: v.optional(v.number()) },
  handler: async (ctx, { workspaceId, since }): Promise<WorkflowSummary[]> => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const scope = { userId, workspaceId };
    const [rows, readiness, runs] = await Promise.all([
      ctx.db.query('workflows').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).order('desc').take(maxWorkflows),
      readinessContext(ctx, scope),
      since === undefined ? [] : ctx.db.query('workflowRuns').withIndex('by_user_workspace_at', (q) =>
        q.eq('userId', userId).eq('workspaceId', workspaceId).gte('at', since)).order('desc').take(countedRuns),
    ]);
    const more = runs.length === countedRuns;
    const stats = new Map<string, { total: number; failed: number; more?: boolean }>();
    for (const run of runs) {
      const current = stats.get(run.workflowId) ?? { total: 0, failed: 0, ...more ? { more } : {} };
      current.total += 1;
      if (run.status === 'failed') current.failed += 1;
      stats.set(run.workflowId, current);
    }
    return rows.map((row) => {
      const definition = parseDefinition(row.definition);
      return {
        id: row._id, name: row.name, enabled: row.enabled, lastRun: row.lastRun, updatedAt: row.updatedAt,
        recentRuns: stats.get(row._id),
        steps: definition.ok ? executionOrder(definition.definition).map((node) => node.type) : [],
        problems: definition.ok ? checkWorkflow(definition.definition, readiness).length : 1,
      };
    });
  },
});

export const get = query({
  args: { workspaceId, id: v.id('workflows') },
  handler: async (ctx, { workspaceId, id }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const row = ownWorkflow(await ctx.db.get('workflows', id), { userId, workspaceId });
    if (!row) return null;
    return { id: row._id, name: row.name, enabled: row.enabled, definition: row.definition, revision: row.revision, template: row.template, updatedAt: row.updatedAt };
  },
});

export const create = mutation({
  args: { workspaceId, template: v.optional(v.string()), timeZone: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, template: templateId, timeZone }): Promise<Id<'workflows'>> => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const scope = { userId, workspaceId };
    await ensureMigrated(ctx, scope);
    const count = (await ctx.db.query('workflows').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).take(maxWorkflows)).length;
    if (count >= maxWorkflows) throw new ConvexError(`A workspace can have ${maxWorkflows} workflows. Delete one you don’t use first.`);
    if (!templateId) return insertWorkflow(ctx, scope, { name: 'Untitled workflow', definition: emptyDefinition(), enabled: false });
    const template = findTemplate(templateId);
    if (!template) throw new ConvexError('That template is unavailable.');
    const built = parsed(template.build({ timeZone: timeZone && isTimeZone(timeZone) ? timeZone : 'UTC' }));
    // The default Slack destination from Workflow settings fills the template's Slack blanks, unless Slack was
    // reconnected to another workspace since it was chosen.
    const slack = (await loadSettings(ctx, scope)).workflowSlack;
    const team = (await readinessContext(ctx, scope)).slackTeam;
    const definition = slack && (!slack.team || !team || slack.team === team)
      ? { ...built, nodes: built.nodes.map((node) => node.type === 'act.slack' && !node.settings.to ? { ...node, settings: { ...node.settings, to: slack } } : node) }
      : built;
    // Templates start off: the person checks the rest, then turns it on.
    return insertWorkflow(ctx, scope, { name: template.name, definition, enabled: false, template: template.id });
  },
});

/**
 * Saves the editor's state. `revision` is the version the editor started from; when the workflow changed since (another
 * tab), nothing is saved and the editor offers to reload or overwrite. An enabled workflow stays on: its steps check
 * their own settings when they run, so an unfinished step fails safely and the editor shows what to fix.
 */
export const save = mutation({
  args: { workspaceId, id: v.id('workflows'), revision: v.number(), name: v.string(), definition: workflowDefinition, force: v.optional(v.boolean()) },
  handler: async (ctx, { workspaceId, id, revision, name: rawName, definition: raw, force }): Promise<{ ok: true; revision: number } | { ok: false; conflict: true; revision: number }> => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const workflow = await load(ctx, { userId, workspaceId }, id);
    if (workflow.revision !== revision && !force) return { ok: false, conflict: true, revision: workflow.revision };
    const name = workflowName.safeParse(rawName);
    if (!name.success) throw new ConvexError(name.error.issues[0]?.message ?? 'Name the workflow.');
    const definition = parsed(raw);
    const next = workflow.revision + 1;
    await ctx.db.patch('workflows', id, { name: name.data, definition, trigger: triggerType(definition), revision: next, updatedAt: Date.now() });
    await syncSchedule(ctx, { ...workflow, definition, enabled: workflow.enabled });
    return { ok: true, revision: next };
  },
});

/** Renames a workflow from the list. A new revision makes an open editor load the new name. */
export const rename = mutation({
  args: { workspaceId, id: v.id('workflows'), name: v.string() },
  handler: async (ctx, { workspaceId, id, name: rawName }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const workflow = await load(ctx, { userId, workspaceId }, id);
    const name = workflowName.safeParse(rawName);
    if (!name.success) throw new ConvexError(name.error.issues[0]?.message ?? 'Name the workflow.');
    if (name.data === workflow.name) return;
    await ctx.db.patch('workflows', id, { name: name.data, revision: workflow.revision + 1, updatedAt: Date.now() });
  },
});

export const setEnabled = mutation({
  args: { workspaceId, id: v.id('workflows'), enabled: v.boolean() },
  handler: async (ctx, { workspaceId, id, enabled }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const scope = { userId, workspaceId };
    const workflow = await load(ctx, scope, id);
    if (enabled) {
      const issues = checkWorkflow(parsed(workflow.definition), await readinessContext(ctx, scope));
      if (issues.length) throw new ConvexError(`Fix ${issues.length === 1 ? 'this problem' : `${issues.length} problems`} first: ${issues[0].message}`);
    } else {
      await cancelRuns(ctx, id, 'Canceled: the workflow was turned off.');
    }
    await ctx.db.patch('workflows', id, { enabled });
    await syncSchedule(ctx, { ...workflow, enabled });
  },
});

export const duplicate = mutation({
  args: { workspaceId, id: v.id('workflows') },
  handler: async (ctx, { workspaceId, id }): Promise<Id<'workflows'>> => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const scope = { userId, workspaceId };
    const workflow = await load(ctx, scope, id);
    const count = (await ctx.db.query('workflows').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).take(maxWorkflows)).length;
    if (count >= maxWorkflows) throw new ConvexError(`A workspace can have ${maxWorkflows} workflows. Delete one you don’t use first.`);
    const name = `${workflow.name.slice(0, 73)} (copy)`;
    return insertWorkflow(ctx, scope, { name, definition: parsed(workflow.definition), enabled: false, template: workflow.template });
  },
});

export const remove = mutation({
  args: { workspaceId, id: v.id('workflows') },
  handler: async (ctx, { workspaceId, id }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    await deleteWorkflow(ctx, await load(ctx, { userId, workspaceId }, id), 'Canceled: the workflow was deleted.');
  },
});

/** Stops a workflow's runs and schedule, deletes it with its builder chats, then removes its runs in the background. */
export async function deleteWorkflow(ctx: MutationCtx, workflow: Doc<'workflows'>, note: string) {
  await cancelRuns(ctx, workflow._id, note);
  await syncSchedule(ctx, { ...workflow, enabled: false });
  await ctx.db.delete('workflows', workflow._id);
  // A workflow keeps at most `maxChats` chats with the builder.
  for (const chat of await ctx.db.query('workflowBuilds').withIndex('by_workflow_updated', (q) => q.eq('workflowId', workflow._id)).take(maxChats)) {
    await removeBuild(ctx, chat);
  }
  await ctx.scheduler.runAfter(0, internal.workflows.manage.removeRuns, { workflowId: workflow._id });
}

/** Deletes a deleted workflow's run history, in batches. Runs still finishing are cleaned up on a later pass. */
export const removeRuns = internalMutation({
  args: { workflowId: v.id('workflows') },
  handler: async (ctx, { workflowId }) => {
    const runs = await ctx.db.query('workflowRuns').withIndex('by_workflow_at', (q) => q.eq('workflowId', workflowId)).take(100);
    for (const mark of await ctx.db.query('workflowMarks').withIndex('by_workflow_node_key', (q) => q.eq('workflowId', workflowId)).take(200)) {
      await ctx.db.delete('workflowMarks', mark._id);
    }
    let waiting = false;
    for (const run of runs) {
      if (run.engineId && !await cleanupEngine(ctx, run.engineId)) {
        // The engine finishes a canceled run asynchronously; its state is removed once it has.
        if (Date.now() - run.at < 10 * 24 * 3_600_000) { waiting = true; continue; }
      }
      await ctx.db.delete('workflowRuns', run._id);
    }
    if (runs.length === 100 || waiting) await ctx.scheduler.runAfter(waiting && runs.length < 100 ? 60_000 : 0, internal.workflows.manage.removeRuns, { workflowId });
  },
});
