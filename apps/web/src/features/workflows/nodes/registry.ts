// Every node type the editor knows, in one place. The canvas, the step picker, the inspector, the lists and validation
// read from here; nothing else knows about individual node types.
import type { StepGlyph, StepTone } from '@reno/ui';
import {
  nodeSpecs, nodeTypes, requirementMissing, type NodeCategory, type NodeSettings, type NodeType, type ReadinessContext, type WorkflowNode,
} from '@reno/core';
import { actionEntries } from './actions';
import { evidenceEntries } from './evidence';
import { logicEntries } from './logic';
import { triggerEntries } from './triggers';
import type { NodeEntry, Registry } from './types';

export const nodeRegistry: Registry = { ...triggerEntries, ...logicEntries, ...evidenceEntries, ...actionEntries };

export const entryOf = <T extends NodeType>(type: T) => nodeRegistry[type] as unknown as NodeEntry<T>;

const categoryTone: Record<NodeCategory, StepTone> = { trigger: 'trigger', logic: 'logic', evidence: 'evidence', action: 'action' };
export const toneOf = (type: NodeType): StepTone => entryOf(type).tone ?? categoryTone[nodeSpecs[type].category];

/** The step's name on the canvas: the person's own, or the node type's. */
export const nodeLabel = (node: Pick<WorkflowNode, 'type' | 'name'>) => node.name?.trim() || entryOf(node.type).label;

export function nodeSummary<T extends NodeType>(node: { type: T; settings: NodeSettings<T> }) {
  return entryOf(node.type).summary(node.settings);
}

/** The step's outputs with labels that may depend on its settings. */
export function portsOf<T extends NodeType>(node: { type: T; settings: NodeSettings<T> }) {
  const entry = entryOf(node.type);
  return nodeSpecs[node.type].outputs.map((port) => ({ ...port, label: entry.portLabel?.(port, node.settings) ?? port.label }));
}

/** "Connect GitHub to use this", when the step needs something the workspace hasn't connected. */
export const blockedBy = (type: NodeType, context: ReadinessContext) => requirementMissing(nodeSpecs[type].requires, context);

export type PickerItem = { type: NodeType; label: string; description: string; glyph: StepGlyph; tone: StepTone };
const groups: { category: NodeCategory; title: string }[] = [
  { category: 'trigger', title: 'Triggers' }, { category: 'logic', title: 'Flow' }, { category: 'evidence', title: 'Checks' }, { category: 'action', title: 'Actions' },
];

/** The step picker's groups, filtered by what the person typed. */
export function pickerGroups(query: string) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (entry: NodeEntry) => {
    const text = [entry.label, entry.description, ...entry.keywords ?? []].join(' ').toLowerCase();
    return words.every((word) => text.includes(word));
  };
  return groups.map(({ category, title }) => ({
    category, title,
    items: nodeTypes.filter((type) => nodeSpecs[type].category === category).map((type) => entryOf(type) as NodeEntry)
      .filter(matches).map((entry): PickerItem => ({ type: entry.type, label: entry.label, description: entry.description, glyph: entry.glyph, tone: toneOf(entry.type) })),
  })).filter(({ items }) => items.length);
}

/** Small glyphs for a list of steps, for the workflow list and templates. */
export const chainOf = (types: NodeType[]) => types.map((type) => ({ glyph: entryOf(type).glyph, tone: toneOf(type), label: entryOf(type).label }));
