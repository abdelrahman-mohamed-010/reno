// The workflow graph's rules, shared by the editor (connection rules), the backend (validation) and the runner
// (the order steps run in). Pure functions over plain data.
import { isTrigger, nodeSpecs, type NodeType } from './nodes';

export type GraphNode = { id: string; type: NodeType; position: { x: number; y: number } };
export type GraphEdge = { id: string; source: string; sourceHandle: string; target: string };
export type Graph<N extends GraphNode = GraphNode, E extends GraphEdge = GraphEdge> = { nodes: N[]; edges: E[] };
export type Connection = { source: string; sourceHandle: string; target: string };
export type GraphProblem = { message: string; nodeId?: string; edgeId?: string };

export const graphLimits = { nodes: 40, edges: 80, notes: 30 } as const;

export const triggerNode = <N extends GraphNode>(graph: Graph<N>) => graph.nodes.find((node) => isTrigger(node.type));
export const outputPorts = (type: NodeType) => nodeSpecs[type].outputs;
export const hasPort = (type: NodeType, port: string) => outputPorts(type).some(({ id }) => id === port);

/** Whether `to` can be reached from `from` by following edges. */
function reaches(edges: GraphEdge[], from: string, to: string) {
  const next = new Map<string, string[]>();
  for (const edge of edges) next.set(edge.source, [...next.get(edge.source) ?? [], edge.target]);
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...next.get(id) ?? []);
  }
  return false;
}

/** Whether a new connection is allowed: a real output to a step's input, once, without a loop. */
export function canConnect(graph: Graph, { source, sourceHandle, target }: Connection): { ok: true } | { ok: false; reason: string } {
  const from = graph.nodes.find((node) => node.id === source);
  const to = graph.nodes.find((node) => node.id === target);
  if (!from || !to) return { ok: false, reason: 'Both steps must be on the canvas.' };
  if (source === target) return { ok: false, reason: 'A step can’t connect to itself.' };
  if (!hasPort(from.type, sourceHandle)) return { ok: false, reason: 'Connect from one of the step’s outputs.' };
  if (isTrigger(to.type)) return { ok: false, reason: 'Nothing can run before the trigger.' };
  if (graph.edges.some((edge) => edge.source === source && edge.sourceHandle === sourceHandle && edge.target === target)) {
    return { ok: false, reason: 'These steps are already connected.' };
  }
  if (reaches(graph.edges, target, source)) return { ok: false, reason: 'That would make a loop. Workflows run in one direction.' };
  return { ok: true };
}

/** Problems that make a graph invalid in any state, draft or not. The backend rejects these. */
export function graphProblems(graph: Graph): GraphProblem[] {
  const problems: GraphProblem[] = [];
  const ids = new Set<string>();
  for (const node of graph.nodes) {
    if (ids.has(node.id)) problems.push({ nodeId: node.id, message: 'Two steps share an ID.' });
    ids.add(node.id);
  }
  if (graph.nodes.filter((node) => isTrigger(node.type)).length > 1) problems.push({ message: 'A workflow has one trigger.' });
  const edgeIds = new Set<string>();
  const accepted: GraphEdge[] = [];
  for (const edge of graph.edges) {
    if (edgeIds.has(edge.id)) { problems.push({ edgeId: edge.id, message: 'Two connections share an ID.' }); continue; }
    edgeIds.add(edge.id);
    const check = canConnect({ nodes: graph.nodes, edges: accepted }, edge);
    if (!check.ok) problems.push({ edgeId: edge.id, nodeId: edge.target, message: check.reason });
    else accepted.push(edge);
  }
  return problems;
}

/** Steps reachable from the trigger. */
export function reachable(graph: Graph, follow: (edge: Graph['edges'][number]) => boolean = () => true) {
  const start = triggerNode(graph);
  const found = new Set<string>();
  if (!start) return found;
  const stack = [start.id];
  while (stack.length) {
    const id = stack.pop()!;
    if (found.has(id)) continue;
    found.add(id);
    for (const edge of graph.edges) if (edge.source === id && follow(edge)) stack.push(edge.target);
  }
  return found;
}

/**
 * Whether every way to reach the step goes through an "Ask me first" that you approved. Such a step is confirmed by you
 * each time, so a change step there doesn't also need the "on its own" opt-in.
 */
export function approvedFirst(graph: Graph, nodeId: string) {
  const approval = new Set(graph.nodes.filter((node) => node.type === 'logic.approval').map((node) => node.id));
  return !reachable(graph, (edge) => !(approval.has(edge.source) && edge.sourceHandle === 'approved')).has(nodeId) && reachable(graph).has(nodeId);
}

/**
 * The order steps run in: a topological order of the steps reachable from the trigger. Among steps that are ready,
 * waits go last (so a wait on one branch doesn't hold up the others), then top to bottom, left to right. The same
 * graph always gives the same order, which the engine needs to replay a run.
 */
export function executionOrder<N extends GraphNode>(graph: Graph<N>): N[] {
  const included = reachable(graph);
  const nodes = graph.nodes.filter((node) => included.has(node.id));
  const edges = graph.edges.filter((edge) => included.has(edge.source) && included.has(edge.target));
  const waiting = new Map(nodes.map((node) => [node.id, 0]));
  for (const edge of edges) waiting.set(edge.target, (waiting.get(edge.target) ?? 0) + 1);
  const rank = (node: N) => [node.type === 'logic.wait' ? 1 : 0, node.position.y, node.position.x] as const;
  const before = (a: N, b: N) => {
    const [ra, rb] = [rank(a), rank(b)];
    for (let index = 0; index < ra.length; index += 1) if (ra[index] !== rb[index]) return ra[index] - rb[index];
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };
  const ready = nodes.filter((node) => waiting.get(node.id) === 0);
  const order: N[] = [];
  while (ready.length) {
    ready.sort(before);
    const node = ready.shift()!;
    order.push(node);
    for (const edge of edges) {
      if (edge.source !== node.id) continue;
      const left = (waiting.get(edge.target) ?? 0) - 1;
      waiting.set(edge.target, left);
      if (left === 0) ready.push(nodes.find((candidate) => candidate.id === edge.target)!);
    }
  }
  return order;
}

/** The grid "Tidy up" lays steps on, and templates use. */
export const layoutGrid = { x: 80, y: 200, column: 260, row: 170 } as const;

/**
 * "Tidy up": positions for every step, left to right. A step's column is one past the furthest step before it, so
 * every connection points right. Its row follows the output it comes from (an If's "No" below its "Yes"), averaged
 * where branches meet; steps that would overlap in a column are pushed apart, top to bottom. Steps not connected to
 * the trigger go in a row underneath. Deterministic: the same graph always gets the same layout.
 */
export function tidyLayout<N extends GraphNode>(graph: Graph<N>): Map<string, { x: number; y: number }> {
  const { x: left, y: top, column, row } = layoutGrid;
  const order = executionOrder(graph);
  const included = new Set(order.map((node) => node.id));
  const columnOf = new Map<string, number>();
  const rowOf = new Map<string, number>();
  for (const node of order) {
    const incoming = graph.edges.filter((edge) => edge.target === node.id && included.has(edge.source));
    columnOf.set(node.id, incoming.length ? Math.max(...incoming.map((edge) => columnOf.get(edge.source)! + 1)) : 0);
  }
  const columns = new Map<number, N[]>();
  for (const node of order) columns.set(columnOf.get(node.id)!, [...columns.get(columnOf.get(node.id)!) ?? [], node]);
  for (const index of [...columns.keys()].sort((a, b) => a - b)) {
    // Where each step would like to be: level with the outputs it comes from.
    const wanted = columns.get(index)!.map((node) => {
      const incoming = graph.edges.filter((edge) => edge.target === node.id && rowOf.has(edge.source));
      const rows = incoming.map((edge) => {
        const source = graph.nodes.find((candidate) => candidate.id === edge.source)!;
        const ports = outputPorts(source.type);
        const port = Math.max(0, ports.findIndex(({ id }) => id === edge.sourceHandle));
        return rowOf.get(edge.source)! + (ports.length > 1 ? port - (ports.length - 1) / 2 : 0);
      });
      return { node, at: rows.length ? rows.reduce((sum, value) => sum + value, 0) / rows.length : 0 };
    }).sort((a, b) => a.at - b.at || a.node.position.y - b.node.position.y || (a.node.id < b.node.id ? -1 : 1));
    // Push apart (at least a row between steps), then move the whole column back up so it stays centered on where its
    // steps wanted to be. Moving every step by the same amount keeps the spacing.
    const placed: number[] = [];
    for (const { at } of wanted) placed.push(placed.length ? Math.max(at, placed[placed.length - 1] + 1) : at);
    const shift = wanted.reduce((sum, { at }, i) => sum + at - placed[i], 0) / wanted.length;
    wanted.forEach(({ node }, i) => rowOf.set(node.id, placed[i] + shift));
  }
  const positions = new Map<string, { x: number; y: number }>();
  for (const node of order) positions.set(node.id, { x: left + columnOf.get(node.id)! * column, y: Math.round(top + rowOf.get(node.id)! * row) });
  const lowestRow = Math.max(0, ...[...rowOf.values()]);
  graph.nodes.filter((node) => !included.has(node.id)).forEach((node, index) =>
    positions.set(node.id, { x: left + index * column, y: Math.round(top + (lowestRow + 1.5) * row) }));
  return positions;
}

/** JSON with object keys sorted, so two copies of the same value compare equal whatever order their keys were written in. */
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]))
  : value;

/**
 * Whether two workflows are the same: steps, settings, positions and connections, in the same order. Sticky notes don't
 * count: they never change what runs, and Ask Reno doesn't touch them.
 */
export const sameDefinition = (a: unknown, b: unknown) => JSON.stringify(canonical(steps(a))) === JSON.stringify(canonical(steps(b)));
const steps = (value: unknown) => value && typeof value === 'object' ? { ...value, notes: undefined } : value ?? null;
