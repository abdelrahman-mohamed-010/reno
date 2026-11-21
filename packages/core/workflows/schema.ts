// The saved workflow: a graph of nodes and edges, one schema for the editor, the backend and the runner.
import { z } from 'zod';
import { graphLimits, graphProblems } from './graph';
import { nodeSettings, workflowClaimState, type NodeType } from './nodes';

export const nodeId = z.string().min(1).max(64).regex(/^[\w-]+$/);
const position = z.object({ x: z.number().finite().min(-100_000).max(100_000), y: z.number().finite().min(-100_000).max(100_000) });
const base = { id: nodeId, position, name: z.string().trim().max(80).optional() };

type NodeSchemas = { [T in NodeType]: z.ZodObject<{ type: z.ZodLiteral<T>; settings: typeof nodeSettings[T]; id: typeof nodeId; position: typeof position; name: z.ZodOptional<z.ZodString> }> };
const nodeSchemas = Object.fromEntries(Object.entries(nodeSettings).map(([type, settings]) =>
  [type, z.object({ ...base, type: z.literal(type), settings })])) as unknown as NodeSchemas;
const nodeOptions = Object.values(nodeSchemas) as [NodeSchemas[NodeType], ...NodeSchemas[NodeType][]];

export const workflowNode = z.discriminatedUnion('type', nodeOptions);
export type WorkflowNode = z.output<typeof workflowNode>;
export type WorkflowNodeOf<T extends NodeType> = Extract<WorkflowNode, { type: T }>;

export const workflowEdge = z.object({
  id: z.string().min(1).max(64).regex(/^[\w:-]+$/),
  source: nodeId,
  sourceHandle: z.string().min(1).max(32),
  target: nodeId,
});
export type WorkflowEdge = z.output<typeof workflowEdge>;

/** A sticky note on the canvas: Markdown that explains the workflow. Never part of what runs. */
export const workflowNote = z.object({
  id: nodeId, position,
  size: z.object({ width: z.number().finite().min(160).max(1200), height: z.number().finite().min(80).max(1200) }),
  text: z.string().max(4000),
});
export type WorkflowNote = z.output<typeof workflowNote>;
export const noteSize = { width: 280, height: 170 } as const;

export const workflowDefinition = z.object({
  version: z.literal(1),
  nodes: z.array(workflowNode).max(graphLimits.nodes),
  edges: z.array(workflowEdge).max(graphLimits.edges),
  notes: z.array(workflowNote).max(graphLimits.notes).optional(),
}).superRefine((graph, ctx) => {
  for (const problem of graphProblems(graph)) ctx.addIssue({ code: 'custom', message: problem.message, path: [problem.edgeId ? 'edges' : 'nodes'] });
});
export type WorkflowDefinition = z.output<typeof workflowDefinition>;
export const emptyDefinition = (): WorkflowDefinition => ({ version: 1, nodes: [], edges: [] });

export const workflowName = z.string().trim().min(1, 'Name the workflow.').max(80, 'Use 80 characters or fewer.');

/** Parses a definition, or returns the first problem in plain words. */
export function parseDefinition(input: unknown): { ok: true; definition: WorkflowDefinition } | { ok: false; message: string } {
  const result = workflowDefinition.safeParse(input);
  if (result.success) return { ok: true, definition: result.data };
  const issue = result.error.issues[0];
  if (issue?.code === 'too_big' && issue.path[0] === 'notes' && issue.path.length === 1) return { ok: false, message: `A workflow can have up to ${graphLimits.notes} notes.` };
  if (issue?.code === 'too_big' && (issue.path[0] === 'nodes' || issue.path[0] === 'edges') && issue.path.length === 1) {
    return { ok: false, message: `A workflow can have up to ${graphLimits.nodes} steps and ${graphLimits.edges} connections.` };
  }
  return { ok: false, message: issue?.code === 'custom' ? issue.message : 'This workflow has settings Reno doesn’t recognize. Reload the editor and try again.' };
}

// ---------------------------------------------------------------------------------------------
// Events: what started a run. Stored on the run, with a key that makes each step run once per event.

export const workflowEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('action'), actionId: z.string() }),
  /** `claimId` is the statement's ID; `topic` its share key, so repeats of one statement share a message. */
  z.object({ type: z.literal('claim'), actionId: z.string(), claimId: z.string(), state: workflowClaimState, topic: z.string() }),
  z.object({ type: z.literal('sentry'), actionId: z.string() }),
  z.object({ type: z.literal('session'), sessionId: z.string() }),
  z.object({ type: z.literal('schedule'), at: z.number(), since: z.number() }),
]);
export type WorkflowEvent = z.output<typeof workflowEvent>;

/** Each workflow runs once per event key. */
export function eventKey(event: WorkflowEvent) {
  switch (event.type) {
    case 'action': return `action:${event.actionId}`;
    case 'claim': return `claim:${event.claimId}:${event.state}`;
    case 'sentry': return `sentry:${event.actionId}`;
    case 'session': return `session:${event.sessionId}`;
    case 'schedule': return `schedule:${event.at}`;
  }
}

/** What a message is about. The agent often repeats a statement; its repeats share one message per state. */
export function eventTopic(event: WorkflowEvent) {
  return event.type === 'claim' ? `claim:${event.topic}:${event.state}` : eventKey(event);
}

export const eventActionId = (event: WorkflowEvent) => 'actionId' in event ? event.actionId : undefined;
