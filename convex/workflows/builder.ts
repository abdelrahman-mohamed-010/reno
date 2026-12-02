// The AI workflow builder. The person describes a workflow in their own words; Reno's agent builds it as a draft, one
// step at a time, through tools that only change that draft (packages/core/workflows/draft.ts), while the editor shows
// the draft and the reply streaming in. The person reviews it, applies it to the editor (one undo step) or discards it,
// and can keep talking to change it. The agent can't save, turn on, send or delete anything, switch "on its own" on, or
// choose where Slack messages go. Design and edge cases: docs/workflows-ai-builder.md.
import {
  Agent, abortStream, createThread, createTool, listStreams, listUIMessages, saveMessage, stepCountIs, syncStreams, vStreamArgs,
  type ToolCtx,
} from '@convex-dev/agent';
import { createAnthropic } from '@ai-sdk/anthropic';
import type { LanguageModelV4 } from '@ai-sdk/provider';
import { z } from 'zod';
import { ConvexError, v } from 'convex/values';
import { paginationOptsValidator } from 'convex/server';
import { components, internal } from '../_generated/api';
import { internalAction, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from '../_generated/server';
import type { Doc, Id } from '../_generated/dataModel';
import {
  applyDraftOp, checkWorkflow, describeDraft, emptyDefinition, nodeCatalog, parseDefinition, sameDefinition, type DraftOp, type WorkflowDefinition,
} from '../../packages/core/index';
import { aiSetup, languageModel, limitReached, type AiConfig } from '../model/ai';
import { assertWorkspace, requireUser } from '../model/auth';
import { loadSettings } from '../model/settings';
import { workflowDefinition, workspaceId } from '../validators';
import { limits } from './lib/limits';
import { ownWorkflow, readinessContext } from './lib/workflow';

/** The longest message the builder takes. */
export const maxPrompt = 2_000;
/** Model calls one message may take: each tool call is a step, then the reply. */
const maxSteps = 24;
/** Chats a workflow keeps. Starting one more deletes the oldest. */
export const maxChats = 30;

/** Tests swap the model for a scripted one (`mockModel` from the Agent component). Never set in production. */
export const builderModel: { override?: LanguageModelV4 } = {};

const instructions = () => `You build workflows in Reno, using tools. Reno records what AI coding agents (Claude Code, Cursor) do in a person's name, checks the claims they make to people, and can undo their actions. A workflow decides what Reno does when something happens: tell the person, put an item in Needs attention, check something, wait, ask first, or undo.

How workflows work: one trigger, then steps connected after it. A step with several outputs (If: true/false; checks: their results; Ask me first: approved/declined/expired) continues only on the output connected. A step reached from two branches runs once. Nothing loops.

Rules:
- Call describe_workflow first. Change only what the person asked for; keep the rest.
- Use the fewest steps that do what was asked. Give steps short names only when the type isn't clear on its own.
- Settings are a JSON object string, for example {"amount":2,"unit":"hours"}. Only include the settings you change.
- Never set optIn, never set "to", and never set webhook "url" or "signingSecret": the person switches "on its own" on, chooses Slack destinations, and enters webhook endpoints themselves.
- Steps that delete or post (act.undo, act.correction) only work after trigger.claim_false. Put logic.approval (Ask me first) before them, connected from "approved", unless the person asked for it to happen on its own.
- Reno writes message bodies itself, from what it checked. For a Slack message or email you may set a short "note" headline in the person's words, with fields like {repository}, {title}, {claim}, {result} or {link}.
- If a tool refuses, read why, fix it and try again. Don't repeat a refused call unchanged.
- When you're done, call describe_workflow, then reply in two to four short sentences: what the workflow does, and what the person still has to fill in or switch on. Plain words, no headings, no lists of node IDs.
- If something can't be done with these steps, say so plainly and build the closest useful workflow.
- If the person only asks a question, answer it without changing anything.

Steps you can use (type: what it does; outputs; settings as JSON Schema):
${nodeCatalog()}`;

function builderAgent(config: AiConfig, workspaceId?: Id<'workspaces'>) {
  return new Agent(components.agent, {
    name: 'Workflow builder',
    languageModel: builderModel.override ?? languageModel(config),
    instructions: instructions(),
    stopWhen: stepCountIs(maxSteps),
    usageHandler: async (ctx, { userId, usage }) => {
      if (userId) await ctx.runMutation(internal.claims.reading.recordAiUsage, { userId, workspaceId, inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0 });
    },
  });
}

/** The tools for one message. They carry its generation, so a stopped or replaced generation can't change the draft. */
function builderTools(threadId: string, generation: number) {
  const edit = (ctx: ToolCtx, op: Record<string, unknown>): Promise<string> => ctx.runMutation(internal.workflows.builder.edit, { threadId, generation, op });
  const settings = z.string().optional().describe('The settings to set, as a JSON object string, for example {"threshold":10}.');
  const step = z.string().describe('A step ID from describe_workflow, like n3.');
  return {
    describe_workflow: createTool({
      description: 'See the workflow as it is now: each step, its settings, where each output goes, and what is still to fill in.',
      inputSchema: z.object({}),
      execute: (ctx: ToolCtx): Promise<string> => ctx.runQuery(internal.workflows.builder.describe, { threadId }),
    }),
    set_trigger: createTool({
      description: 'Set what starts the workflow. Replaces the trigger if there is one, keeping its connections.',
      inputSchema: z.object({ type: z.string().describe('A trigger type, like trigger.claim_false.'), settings }),
      execute: (ctx: ToolCtx, input) => edit(ctx, { op: 'set_trigger', ...input }),
    }),
    add_step: createTool({
      description: 'Add a step, connected after another step\'s output when "after" is given.',
      inputSchema: z.object({
        type: z.string().describe('A step type, like act.slack.'), settings,
        after: z.object({ step, output: z.string().optional().describe('The output to continue from, like "true" or "approved". Leave out for steps with one output.') }).optional(),
        name: z.string().max(60).optional().describe('A short name for the step, only when its type isn\'t clear enough.'),
      }),
      execute: (ctx: ToolCtx, input) => edit(ctx, { op: 'add_step', ...input }),
    }),
    update_step: createTool({
      description: 'Change a step\'s settings or name.',
      inputSchema: z.object({ step, settings, name: z.string().max(60).optional() }),
      execute: (ctx: ToolCtx, input) => edit(ctx, { op: 'update_step', ...input }),
    }),
    connect: createTool({
      description: 'Connect a step\'s output to another step.',
      inputSchema: z.object({ from: step, output: z.string().optional(), to: step }),
      execute: (ctx: ToolCtx, input) => edit(ctx, { op: 'connect', ...input }),
    }),
    disconnect: createTool({
      description: 'Remove a connection between two steps.',
      inputSchema: z.object({ from: step, output: z.string().optional(), to: step }),
      execute: (ctx: ToolCtx, input) => edit(ctx, { op: 'disconnect', ...input }),
    }),
    remove_step: createTool({
      description: 'Remove a step and its connections.',
      inputSchema: z.object({ step }),
      execute: (ctx: ToolCtx, input) => edit(ctx, { op: 'remove_step', ...input }),
    }),
    rename_workflow: createTool({
      description: 'Name the workflow, in a few plain words, like "Ping me about false claims".',
      inputSchema: z.object({ name: z.string().min(1).max(80) }),
      execute: (ctx: ToolCtx, input) => edit(ctx, { op: 'rename', ...input }),
    }),
  };
}

/** The stored draft, checked by the same schema as every workflow. */
const draftOf = (build: Doc<'workflowBuilds'>): WorkflowDefinition => {
  const parsed = build.draft ? parseDefinition(build.draft) : undefined;
  return parsed?.ok ? parsed.definition : emptyDefinition();
};
/** The workflow's open chat: the one without `closedAt`. The others are in its history. */
const openChatOf = (ctx: QueryCtx, workflowId: Id<'workflows'>) => ctx.db.query('workflowBuilds')
  .withIndex('by_workflow_closed', (q) => q.eq('workflowId', workflowId).eq('closedAt', undefined)).order('desc').first();
/** A chat's title: the start of its first message, on one line. */
const titleOf = (prompt: string) => { const line = prompt.replace(/\s+/g, ' ').trim(); return line.length > 80 ? `${line.slice(0, 79)}…` : line; };
const buildByThread = (ctx: QueryCtx, threadId: string) => ctx.db.query('workflowBuilds').withIndex('by_thread', (q) => q.eq('threadId', threadId)).first();

async function ownedWorkflow(ctx: QueryCtx, workspaceId: Id<'workspaces'> | undefined, workflowId: Id<'workflows'>) {
  const userId = await requireUser(ctx);
  await assertWorkspace(ctx, userId, workspaceId);
  const workflow = await ctx.db.get('workflows', workflowId);
  if (!ownWorkflow(workflow, { userId, workspaceId })) throw new ConvexError('This workflow is unavailable.');
  return { userId, workflow: workflow! };
}

export type BuildState = {
  available: boolean;
  /** Why the builder can't run on this server, naming the setting to fix. */
  problem?: string;
  build: Pick<Doc<'workflowBuilds'>, 'threadId' | 'status' | 'draft' | 'base' | 'name' | 'error' | 'updatedAt'> | null;
};

/** The builder for one workflow: whether it can run here, and its conversation and draft. */
export const state = query({
  args: { workspaceId, workflowId: v.id('workflows') },
  handler: async (ctx, { workspaceId, workflowId }): Promise<BuildState> => {
    await ownedWorkflow(ctx, workspaceId, workflowId);
    const build = await openChatOf(ctx, workflowId);
    const setup = aiSetup('builder');
    return {
      available: setup.ok, ...(!setup.ok && { problem: setup.problem }),
      build: build && { threadId: build.threadId, status: build.status, draft: build.draft, base: build.base, name: build.name, error: build.error, updatedAt: build.updatedAt },
    };
  },
});

/** The conversation, with the reply that is still streaming. */
export const messages = query({
  args: { threadId: v.string(), paginationOpts: paginationOptsValidator, streamArgs: vStreamArgs },
  handler: async (ctx, { threadId, paginationOpts, streamArgs }) => {
    const userId = await requireUser(ctx);
    const build = await buildByThread(ctx, threadId);
    if (!build || build.userId !== userId) throw new ConvexError('This conversation is unavailable.');
    const paginated = await listUIMessages(ctx, components.agent, { threadId, paginationOpts });
    const streams = await syncStreams(ctx, components.agent, { threadId, streamArgs });
    return { ...paginated, streams };
  },
});

/**
 * Sends the person's message and starts building. `base` is the workflow as it is in the editor now, saved or not: a
 * new draft starts from it. A proposal still waiting for review is refined instead, so "make it wait two hours" changes
 * what's on screen.
 */
export const send = mutation({
  args: { workspaceId, workflowId: v.id('workflows'), prompt: v.string(), base: workflowDefinition },
  handler: async (ctx, { workspaceId, workflowId, prompt: raw, base: rawBase }) => {
    const { userId, workflow } = await ownedWorkflow(ctx, workspaceId, workflowId);
    const setup = aiSetup('builder');
    if (!setup.ok) throw new ConvexError(`Ask Reno can’t run: ${setup.problem}`);
    const prompt = raw.trim();
    if (!prompt) throw new ConvexError('Describe what the workflow should do.');
    if (prompt.length > maxPrompt) throw new ConvexError(`Keep it under ${maxPrompt} characters.`);
    const parsed = parseDefinition(rawBase);
    if (!parsed.ok) throw new ConvexError(parsed.message);
    const existing = await openChatOf(ctx, workflowId);
    if (existing?.status === 'building') throw new ConvexError('Reno is still building. Wait for it, or stop it first.');
    // Only a message that starts a reply counts toward the hourly limit.
    const allowed = await limits.limit(ctx, 'workflowBuilder', { key: userId });
    if (!allowed.ok) throw new ConvexError('You’ve sent the builder a lot of messages this hour. Try again in a few minutes.');
    const now = Date.now();
    let build: { id: Id<'workflowBuilds'>; threadId: string; generation: number };
    if (!existing) {
      const threadId = await createThread(ctx, components.agent, { userId, title: workflow.name });
      const id = await ctx.db.insert('workflowBuilds', {
        userId, workspaceId, workflowId, threadId, status: 'building', draft: parsed.definition, base: parsed.definition, generation: 1, updatedAt: now,
        title: titleOf(prompt),
      });
      build = { id, threadId, generation: 1 };
      // The oldest chats go once there are more than the workflow keeps.
      const chats = await ctx.db.query('workflowBuilds').withIndex('by_workflow_updated', (q) => q.eq('workflowId', workflowId)).order('desc').take(maxChats + 5);
      for (const old of chats.slice(maxChats)) if (old.closedAt) await removeBuild(ctx, old);
    } else {
      const refining = existing.status === 'ready' && existing.draft;
      await ctx.db.patch('workflowBuilds', existing._id, {
        status: 'building', error: undefined, generation: existing.generation + 1, updatedAt: now,
        draft: refining ? existing.draft : parsed.definition, base: refining ? existing.base : parsed.definition, name: refining ? existing.name : undefined,
        title: existing.title ?? titleOf(prompt),
      });
      build = { id: existing._id, threadId: existing.threadId, generation: existing.generation + 1 };
    }
    const { messageId } = await saveMessage(ctx, components.agent, { threadId: build.threadId, userId, prompt });
    await ctx.scheduler.runAfter(0, internal.workflows.builder.generate, { threadId: build.threadId, generation: build.generation, userId, promptMessageId: messageId });
  },
});

/** One reply: the agent edits the draft through its tools while its words stream to the editor. */
export const generate = internalAction({
  args: { threadId: v.string(), generation: v.number(), userId: v.string(), promptMessageId: v.string() },
  handler: async (ctx, { threadId, generation, userId, promptMessageId }) => {
    // Stopped, replaced or deleted before it began: don't spend a model call on it.
    const running = await ctx.runQuery(internal.workflows.builder.current, { threadId, generation });
    if (!running) return;
    const { workspaceId } = running;
    let error: string | undefined;
    const setup = aiSetup('builder');
    const reserved = setup.ok ? await ctx.runMutation(internal.claims.reading.reserveAi, { userId, workspaceId }) : undefined;
    if (!setup.ok) {
      error = `Ask Reno can’t run: ${setup.problem}`;
    } else if (!reserved?.ok) {
      error = `Ask Reno is paused until next month: ${limitReached(reserved?.limit ?? 0)}.`;
    } else {
      // A failed model call doesn't throw: the stream ends and the error arrives here.
      let failure: unknown;
      try {
        const result = await builderAgent(setup.config, workspaceId).streamText(ctx, { threadId, userId }, {
          promptMessageId, tools: builderTools(threadId, generation),
          onError: ({ error: streamed }) => { failure ??= streamed; },
        }, { saveStreamDeltas: { chunking: 'word', throttleMs: 80 } });
        await result.consumeStream();
      } catch (thrown) {
        failure ??= thrown;
      }
      if (failure !== undefined) error = readableModelError(failure, setup.config);
    }
    await ctx.runMutation(internal.workflows.builder.finished, { threadId, generation, error });
  },
});

/** What went wrong with the model, in words that say how to fix it. */
function readableModelError(thrown: unknown, config: AiConfig) {
  if (thrown instanceof ConvexError && typeof thrown.data === 'string') return thrown.data;
  const raw = thrown instanceof Error ? thrown.message : String(thrown);
  const text = config.key ? raw.replaceAll(config.key, '…') : raw;
  console.error(`Workflow builder failed: ${text.slice(0, 500)}`);
  if (/\btools?\b.*(?:not supported|unsupported|does not support)|(?:not support|unsupported).*\btools?\b/i.test(text)) {
    return `The model ${config.model} can’t use tools, which Ask Reno needs. Choose one that can in ${config.modelSetting}.`;
  }
  if (/401|403|API key|permission|unauthori[sz]ed/i.test(text)) return `The AI key was rejected. Check ${config.keySetting} on this Reno server.`;
  if (/404|not found/i.test(text)) return `The AI model ${config.model} wasn’t found. Check ${config.modelSetting} on this Reno server.`;
  if (/429|quota|rate/i.test(text)) return 'The AI service is busy or over its quota. Try again in a minute.';
  return 'The builder stopped unexpectedly. What it built so far is kept; send your message again to continue.';
}

/** The workspace of the reply that is still building, or null once it's stopped, replaced, or deleted with its workflow. */
export const current = internalQuery({
  args: { threadId: v.string(), generation: v.number() },
  handler: async (ctx, { threadId, generation }) => {
    const build = await buildByThread(ctx, threadId);
    return build?.status === 'building' && build.generation === generation ? { workspaceId: build.workspaceId } : null;
  },
});

/** The draft as the agent reads it, with what's left to fill in, from the same checks as the editor. */
export const describe = internalQuery({
  args: { threadId: v.string() },
  handler: async (ctx, { threadId }): Promise<string> => {
    const build = await buildByThread(ctx, threadId);
    if (!build) return 'The workflow is no longer available.';
    const definition = draftOf(build);
    const problems = checkWorkflow(definition, await readinessContext(ctx, { userId: build.userId, workspaceId: build.workspaceId }));
    return `${build.name ? `Name: ${build.name}\n` : ''}${describeDraft(definition, problems)}`;
  },
});

const draftOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('set_trigger'), type: z.string(), settings: z.string().optional() }),
  z.object({ op: z.literal('add_step'), type: z.string(), settings: z.string().optional(), after: z.object({ step: z.string(), output: z.string().optional() }).optional(), name: z.string().optional() }),
  z.object({ op: z.literal('update_step'), step: z.string(), settings: z.string().optional(), name: z.string().optional() }),
  z.object({ op: z.literal('connect'), from: z.string(), output: z.string().optional(), to: z.string() }),
  z.object({ op: z.literal('disconnect'), from: z.string(), output: z.string().optional(), to: z.string() }),
  z.object({ op: z.literal('remove_step'), step: z.string() }),
  z.object({ op: z.literal('rename'), name: z.string() }),
]);

/** One tool call's change to the draft. Returns what happened, or why it was refused, for the agent to read. */
export const edit = internalMutation({
  args: { threadId: v.string(), generation: v.number(), op: v.any() },
  handler: async (ctx, { threadId, generation, op: raw }): Promise<string> => {
    const build = await buildByThread(ctx, threadId);
    if (!build || build.status !== 'building' || build.generation !== generation) return 'Stopped: the person stopped you or sent a new message. Make no more changes.';
    const op = draftOp.safeParse(raw);
    if (!op.success) return `Not done: ${op.error.issues[0]?.message ?? 'the request was malformed'}.`;
    if (op.data.op === 'rename') {
      const name = op.data.name.trim().slice(0, 80);
      if (!name) return 'Not done: give the workflow a name.';
      await ctx.db.patch('workflowBuilds', build._id, { name, updatedAt: Date.now() });
      return `Named the workflow “${name}”.`;
    }
    let settings: Record<string, unknown> | undefined;
    if ('settings' in op.data && op.data.settings?.trim()) {
      try {
        const value: unknown = JSON.parse(op.data.settings);
        if (!value || typeof value !== 'object' || Array.isArray(value)) return 'Not done: settings must be a JSON object, like {"amount":2}.';
        settings = value as Record<string, unknown>;
      } catch { return 'Not done: settings aren’t valid JSON. Send a JSON object, like {"amount":2}.'; }
    }
    const defaults = { slack: (await loadSettings(ctx, { userId: build.userId, workspaceId: build.workspaceId })).workflowSlack };
    const result = applyDraftOp(draftOf(build), { ...op.data, ...settings && { settings } } as DraftOp, defaults);
    if (!result.ok) return `Not done: ${result.message}`;
    await ctx.db.patch('workflowBuilds', build._id, { draft: result.definition, updatedAt: Date.now() });
    return result.message;
  },
});

/** A reply finished. With changes, the draft waits for review; without any (a question answered), there's nothing to review. */
export const finished = internalMutation({
  args: { threadId: v.string(), generation: v.number(), error: v.optional(v.string()) },
  handler: async (ctx, { threadId, generation, error }) => {
    const build = await buildByThread(ctx, threadId);
    if (!build || build.generation !== generation || build.status !== 'building') return;
    const changed = !sameDefinition(build.draft, build.base) || Boolean(build.name);
    await ctx.db.patch('workflowBuilds', build._id, {
      status: error ? (changed ? 'ready' : 'failed') : changed ? 'ready' : 'idle', error, updatedAt: Date.now(),
    });
  },
});

async function ownedBuild(ctx: MutationCtx, workspaceId: Id<'workspaces'> | undefined, workflowId: Id<'workflows'>) {
  await ownedWorkflow(ctx, workspaceId, workflowId);
  const build = await openChatOf(ctx, workflowId);
  if (!build) throw new ConvexError('There’s nothing from the builder here.');
  return build;
}

/** Stops building. What was built so far stays on screen to review; the agent's later edits are refused. */
export const stop = mutation({
  args: { workspaceId, workflowId: v.id('workflows') },
  handler: async (ctx, { workspaceId, workflowId }) => {
    const build = await ownedBuild(ctx, workspaceId, workflowId);
    if (build.status !== 'building') return;
    for (const stream of await listStreams(ctx, components.agent, { threadId: build.threadId, includeStatuses: ['streaming'] })) {
      await abortStream(ctx, components.agent, { streamId: stream.streamId, reason: 'Stopped by the person' });
    }
    const changed = !sameDefinition(build.draft, build.base) || Boolean(build.name);
    await ctx.db.patch('workflowBuilds', build._id, { status: changed ? 'ready' : 'idle', generation: build.generation + 1, updatedAt: Date.now() });
  },
});

/** The person applied the draft in the editor (or discarded it). The next message starts from the editor again. */
export const settle = mutation({
  args: { workspaceId, workflowId: v.id('workflows') },
  handler: async (ctx, { workspaceId, workflowId }) => {
    const build = await ownedBuild(ctx, workspaceId, workflowId);
    if (build.status === 'building') throw new ConvexError('Reno is still building. Stop it first.');
    await ctx.db.patch('workflowBuilds', build._id, { status: 'idle', draft: undefined, base: undefined, name: undefined, error: undefined, updatedAt: Date.now() });
  },
});

/** Why the open chat can't be put away now, if it can't: it's building, or its draft waits for review. */
function busyChat(chat: Doc<'workflowBuilds'>) {
  if (chat.status === 'building') return 'Reno is still building. Stop it first.';
  if (chat.status === 'ready' && chat.draft) return 'Apply or discard the draft first.';
  return undefined;
}
const closed = (now: number) => ({ closedAt: now, status: 'idle' as const, draft: undefined, base: undefined, name: undefined, error: undefined });

/** Starts a new chat. The current one moves to the history, where it can be opened again. */
export const newChat = mutation({
  args: { workspaceId, workflowId: v.id('workflows') },
  handler: async (ctx, { workspaceId, workflowId }) => {
    await ownedWorkflow(ctx, workspaceId, workflowId);
    const chat = await openChatOf(ctx, workflowId);
    if (!chat) return;
    const busy = busyChat(chat);
    if (busy) throw new ConvexError(busy);
    await ctx.db.patch('workflowBuilds', chat._id, closed(Date.now()));
  },
});

/** Opens an earlier chat from the history, to read it or carry on. The open one moves to the history. */
export const openChat = mutation({
  args: { workspaceId, workflowId: v.id('workflows'), chatId: v.id('workflowBuilds') },
  handler: async (ctx, { workspaceId, workflowId, chatId }) => {
    const { userId } = await ownedWorkflow(ctx, workspaceId, workflowId);
    const target = await ctx.db.get('workflowBuilds', chatId);
    if (!target || target.workflowId !== workflowId || target.userId !== userId) throw new ConvexError('This conversation is unavailable.');
    if (!target.closedAt) return;
    const chat = await openChatOf(ctx, workflowId);
    if (chat) {
      const busy = busyChat(chat);
      if (busy) throw new ConvexError(busy);
      await ctx.db.patch('workflowBuilds', chat._id, closed(Date.now()));
    }
    await ctx.db.patch('workflowBuilds', chatId, { closedAt: undefined, status: 'idle', draft: undefined, base: undefined, name: undefined, error: undefined });
  },
});

export type ChatSummary = { id: Id<'workflowBuilds'>; title: string; updatedAt: number; open: boolean };

/** The workflow's chats, most recent first, a page at a time. */
export const history = query({
  args: { workspaceId, workflowId: v.id('workflows'), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { workspaceId, workflowId, paginationOpts }) => {
    await ownedWorkflow(ctx, workspaceId, workflowId);
    const page = await ctx.db.query('workflowBuilds').withIndex('by_workflow_updated', (q) => q.eq('workflowId', workflowId)).order('desc').paginate(paginationOpts);
    return { ...page, page: page.page.map((chat): ChatSummary => ({ id: chat._id, title: chat.title ?? 'Untitled chat', updatedAt: chat.updatedAt, open: !chat.closedAt })) };
  },
});

/** Deletes a chat and its messages. Used for the oldest chats, and when a workflow or an account is deleted. */
export async function removeBuild(ctx: MutationCtx, build: Doc<'workflowBuilds'>) {
  await builderAgentForCleanup().deleteThreadAsync(ctx, { threadId: build.threadId });
  await ctx.db.delete('workflowBuilds', build._id);
}

/** Deleting a thread needs an Agent but never calls its model, so no key is needed. */
const builderAgentForCleanup = () => new Agent(components.agent, { name: 'Workflow builder', languageModel: builderModel.override ?? createAnthropic({ apiKey: 'unused' })('unused') });
