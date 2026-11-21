// Lays out a workflow's steps on the canvas, for templates and test fixtures.
import { defaultNodeSettings, type NodeSettings, type NodeType } from './nodes';
import type { WorkflowDefinition, WorkflowNode } from './schema';

type Step = { [T in NodeType]: { type: T; settings?: Partial<NodeSettings<T>>; from?: string; port?: string } }[NodeType];

/** Lays steps out left to right. `from` and `port` connect a step to an earlier one (default: the previous step). */
export function flow(steps: Step[]): WorkflowDefinition {
  const nodes = steps.map((step, index) => ({
    id: `n${index + 1}`, type: step.type, position: { x: 80 + index * 260, y: 200 },
    settings: { ...defaultNodeSettings(step.type), ...step.settings },
  })) as WorkflowNode[];
  const edges = steps.slice(1).map((step, index) => {
    const source = step.from ?? `n${index + 1}`;
    return { id: `e${index + 1}`, source, sourceHandle: step.port ?? 'main', target: `n${index + 2}` };
  });
  return { version: 1, nodes, edges };
}

type Placed = { [T in NodeType]: {
  key: string; type: T; settings?: Partial<NodeSettings<T>>;
  /** Column and row on the canvas. Rows above the trigger's are negative. */
  at: [number, number];
  /** The steps this one follows: a key for a step's only output, or [key, output]. Several make the branches meet. */
  after?: (string | [string, string])[];
} }[NodeType];

/** A workflow with branches, laid out on a grid. */
export function branches(steps: Placed[]): WorkflowDefinition {
  const ids = new Map(steps.map((step, index) => [step.key, `n${index + 1}`]));
  const id = (key: string) => {
    const found = ids.get(key);
    if (!found) throw new Error(`Template step ${key} doesn’t exist`);
    return found;
  };
  const nodes = steps.map((step) => ({
    id: id(step.key), type: step.type, position: { x: 80 + step.at[0] * 260, y: 200 + step.at[1] * 170 },
    settings: { ...defaultNodeSettings(step.type), ...step.settings },
  })) as WorkflowNode[];
  const edges = steps.flatMap((step) => (step.after ?? []).map((from) => {
    const [key, port] = typeof from === 'string' ? [from, 'main'] : from;
    return { source: id(key), sourceHandle: port, target: id(step.key) };
  })).map((edge, index) => ({ id: `e${index + 1}`, ...edge }));
  return { version: 1, nodes, edges };
}
