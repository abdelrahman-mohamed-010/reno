// Changing a workflow draft one operation at a time, for the AI builder (convex/workflows/builder.ts). Each operation
// keeps the draft valid by the same schema and graph rules as the editor, or is refused with a reason the model can act
// on. Some choices stay the person's: an operation never switches "on its own" on for a step that deletes or posts,
// never picks a Slack destination (only the workspace's default one), and never picks Slack channels or people in a rule.
import { canConnect, graphLimits, tidyLayout, triggerNode } from './graph';
import { defaultNodeSettings, isTrigger, nodeSettings, nodeSpecs, nodeTypes, type Condition, type ConditionRule, type NodeType, type SlackTarget } from './nodes';
import { parseDefinition, type WorkflowDefinition, type WorkflowNode } from './schema';

type Settings = Record<string, unknown>;
export type DraftOp =
  | { op: 'set_trigger'; type: string; settings?: Settings }
  | { op: 'add_step'; type: string; settings?: Settings; after?: { step: string; output?: string }; name?: string }
  | { op: 'update_step'; step: string; settings?: Settings; name?: string }
  | { op: 'connect'; from: string; output?: string; to: string }
  | { op: 'disconnect'; from: string; output?: string; to: string }
  | { op: 'remove_step'; step: string };
/** What fills in for the person where the draft can't choose: the workspace's default Slack destination. */
export type DraftDefaults = { slack?: SlackTarget };
export type DraftChange = { ok: true; definition: WorkflowDefinition; message: string } | { ok: false; message: string };

const refuse = (message: string): DraftChange => ({ ok: false, message });
const isNodeType = (value: string): value is NodeType => (nodeTypes as string[]).includes(value);
const nextId = (nodes: WorkflowNode[]) => `n${Math.max(0, ...nodes.map((node) => Number(/^n(\d+)$/.exec(node.id)?.[1] ?? 0))) + 1}`;
const label = (node: WorkflowNode) => `${node.id} (${node.type})`;

/**
 * A step's settings: its current ones (or the defaults), with the requested changes. Settings that are the person's
 * own choice are kept as they were, and the model is told why.
 */
function settingsFor(type: NodeType, requested: Settings = {}, current: Settings | undefined, defaults: DraftDefaults) {
  const notes: string[] = [];
  const next: Settings = { ...(current ?? defaultNodeSettings(type)), ...requested };
  if ((type === 'act.undo' || type === 'act.correction') && 'optIn' in requested && requested.optIn !== (current?.optIn ?? false)) {
    next.optIn = current?.optIn ?? false;
    notes.push('“On its own” stays as it was: only the person can switch it on. Put Ask me first before this step instead.');
  }
  if (type === 'act.slack') {
    if ('to' in requested && (requested.to as SlackTarget | null)?.id !== defaults.slack?.id) {
      next.to = current?.to ?? null;
      notes.push('Where Slack messages go is the person’s choice; the step keeps its destination.');
    }
    if (!current && !next.to && defaults.slack) next.to = defaults.slack;
  }
  if (type === 'act.webhook') {
    if (('url' in requested && requested.url !== (current?.url ?? '')) || ('signingSecret' in requested && requested.signingSecret !== (current?.signingSecret ?? ''))) {
      next.url = current?.url ?? '';
      next.signingSecret = current?.signingSecret ?? '';
      notes.push('Webhook URLs and signing secrets are the person’s choice; leave them for the person to fill in.');
    }
  }
  const parsed = nodeSettings[type].safeParse(next);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false as const, message: `${type} settings: ${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}` };
  }
  const settings = parsed.data as Settings;
  if ((type === 'logic.if' || type === 'logic.filter') && 'condition' in requested) {
    const kept = keepPickedSlack(settings.condition as Condition, current?.condition as Condition | undefined);
    if (kept !== settings.condition) {
      settings.condition = kept;
      notes.push('Slack channels and people in rules are the person’s choice; those rules keep only what the person picked.');
    }
  }
  return { ok: true as const, settings, notes };
}

const pickedInSlack = (rule: ConditionRule) => rule.field === 'slack_channel' || rule.field === 'slack_mention';

/** Slack channels and people stay the ones the person picked: the model can't know real Slack IDs. */
function keepPickedSlack(condition: Condition, current?: Condition): Condition {
  const picked = new Set((current?.rules ?? []).flatMap((rule) => pickedInSlack(rule) && 'values' in rule
    ? (rule.values as { id: string }[]).map(({ id }) => `${rule.field}:${id}`) : []));
  let changed = false;
  const rules = condition.rules.map((rule) => {
    if (!pickedInSlack(rule) || !('values' in rule)) return rule;
    const values = (rule.values as { id: string }[]).filter(({ id }) => picked.has(`${rule.field}:${id}`));
    if (values.length === rule.values.length) return rule;
    changed = true;
    return { ...rule, values } as ConditionRule;
  });
  return changed ? { ...condition, rules } : condition;
}

/** Lays the draft out and checks it against the editor's rules. */
function finish(definition: WorkflowDefinition, message: string): DraftChange {
  const positions = tidyLayout(definition);
  const laid = { ...definition, nodes: definition.nodes.map((node) => ({ ...node, position: positions.get(node.id) ?? node.position })) };
  const parsed = parseDefinition(laid);
  return parsed.ok ? { ok: true, definition: parsed.definition, message } : refuse(parsed.message);
}

/** The output to use: the one asked for, or the only one. Refuses a missing or unknown output with the real ones. */
function outputOf(node: WorkflowNode, output?: string): { ok: true; port: string } | { ok: false; message: string } {
  const ports = nodeSpecs[node.type].outputs.map(({ id }) => id);
  if (!ports.length) return { ok: false, message: `${label(node)} has no outputs: nothing can follow it.` };
  if (output === undefined || output === '') return ports.length === 1 ? { ok: true, port: ports[0] } : { ok: false, message: `Say which output of ${label(node)}: ${ports.join(', ')}.` };
  return ports.includes(output) ? { ok: true, port: output } : { ok: false, message: `${label(node)} has no output "${output}". Its outputs: ${ports.join(', ')}.` };
}

export function applyDraftOp(definition: WorkflowDefinition, change: DraftOp, defaults: DraftDefaults = {}): DraftChange {
  const find = (id: string) => definition.nodes.find((node) => node.id === id);
  switch (change.op) {
    case 'set_trigger': {
      if (!isNodeType(change.type) || !isTrigger(change.type)) return refuse(`${change.type} isn’t a trigger. Triggers: ${nodeTypes.filter(isTrigger).join(', ')}.`);
      const current = triggerNode(definition);
      const settings = settingsFor(change.type, change.settings, current?.type === change.type ? current.settings as Settings : undefined, defaults);
      if (!settings.ok) return refuse(settings.message);
      // Every trigger has one output, so its connections stay.
      const node = { id: current?.id ?? nextId(definition.nodes), type: change.type, position: current?.position ?? { x: 0, y: 0 }, settings: settings.settings } as WorkflowNode;
      const nodes = current ? definition.nodes.map((candidate) => candidate.id === current.id ? node : candidate) : [node, ...definition.nodes];
      return finish({ ...definition, nodes }, [`Trigger ${node.id} is ${change.type}.`, ...settings.notes].join(' '));
    }
    case 'add_step': {
      if (!isNodeType(change.type)) return refuse(`There’s no step called ${change.type}.`);
      if (isTrigger(change.type)) return refuse('A workflow has one trigger. Use set_trigger to change it.');
      if (definition.nodes.length >= graphLimits.nodes) return refuse(`A workflow can have up to ${graphLimits.nodes} steps.`);
      const settings = settingsFor(change.type, change.settings, undefined, defaults);
      if (!settings.ok) return refuse(settings.message);
      const id = nextId(definition.nodes);
      const name = change.name?.trim().slice(0, 60) || undefined;
      const node = { id, type: change.type, position: { x: 0, y: 0 }, settings: settings.settings, ...name && { name } } as WorkflowNode;
      let next: WorkflowDefinition = { ...definition, nodes: [...definition.nodes, node] };
      let where = '';
      if (change.after) {
        const source = find(change.after.step);
        if (!source) return refuse(`There’s no step ${change.after.step}.`);
        const port = outputOf(source, change.after.output);
        if (!port.ok) return refuse(port.message);
        const connection = { source: source.id, sourceHandle: port.port, target: id };
        const check = canConnect(next, connection);
        if (!check.ok) return refuse(check.reason);
        next = { ...next, edges: [...next.edges, { id: `${source.id}:${port.port}:${id}`, ...connection }] };
        where = ` after ${label(source)}${port.port === 'main' ? '' : ` on "${port.port}"`}`;
      }
      return finish(next, [`Added ${label(node)}${where}.`, ...settings.notes].join(' '));
    }
    case 'update_step': {
      const node = find(change.step);
      if (!node) return refuse(`There’s no step ${change.step}.`);
      const settings = settingsFor(node.type, change.settings, node.settings as Settings, defaults);
      if (!settings.ok) return refuse(settings.message);
      const name = change.name === undefined ? node.name : change.name.trim().slice(0, 60) || undefined;
      const updated = { ...node, settings: settings.settings, name } as WorkflowNode;
      if (!updated.name) delete updated.name;
      return finish({ ...definition, nodes: definition.nodes.map((candidate) => candidate.id === node.id ? updated : candidate) },
        [`Updated ${label(node)}.`, ...settings.notes].join(' '));
    }
    case 'connect': {
      const source = find(change.from);
      const target = find(change.to);
      if (!source || !target) return refuse(`There’s no step ${source ? change.to : change.from}.`);
      const port = outputOf(source, change.output);
      if (!port.ok) return refuse(port.message);
      const connection = { source: source.id, sourceHandle: port.port, target: target.id };
      const check = canConnect(definition, connection);
      if (!check.ok) return refuse(check.reason);
      return finish({ ...definition, edges: [...definition.edges, { id: `${source.id}:${port.port}:${target.id}`, ...connection }] },
        `Connected ${label(source)}${port.port === 'main' ? '' : ` "${port.port}"`} to ${label(target)}.`);
    }
    case 'disconnect': {
      const edges = definition.edges.filter((edge) => !(edge.source === change.from && edge.target === change.to && (!change.output || edge.sourceHandle === change.output)));
      if (edges.length === definition.edges.length) return refuse(`${change.from} isn’t connected to ${change.to}.`);
      return finish({ ...definition, edges }, `Disconnected ${change.from} from ${change.to}.`);
    }
    case 'remove_step': {
      const node = find(change.step);
      if (!node) return refuse(`There’s no step ${change.step}.`);
      if (isTrigger(node.type)) return refuse('The trigger can’t be removed. Use set_trigger to change it.');
      return finish({
        ...definition,
        nodes: definition.nodes.filter((candidate) => candidate.id !== node.id),
        edges: definition.edges.filter((edge) => edge.source !== node.id && edge.target !== node.id),
      }, `Removed ${label(node)} and its connections.`);
    }
  }
}

/** The draft as the model reads it: each step with its settings, then where each output goes. */
export function describeDraft(definition: WorkflowDefinition, problems: { nodeId?: string; message: string }[] = []) {
  if (!definition.nodes.length) return 'The workflow is empty. Start with set_trigger.';
  const lines = definition.nodes.map((node) => {
    const outputs = nodeSpecs[node.type].outputs.map(({ id }) => {
      const targets = definition.edges.filter((edge) => edge.source === node.id && edge.sourceHandle === id).map((edge) => edge.target);
      return `${id} → ${targets.length ? targets.join(', ') : '(nothing)'}`;
    });
    return `${node.id}${node.name ? ` “${node.name}”` : ''}: ${node.type} ${JSON.stringify(node.settings)}${outputs.length ? `\n  ${outputs.join('; ')}` : ''}`;
  });
  const found = problems.map((problem) => `- ${problem.nodeId ? `${problem.nodeId}: ` : ''}${problem.message}`);
  return [...lines, found.length ? `Still to fill in or fix:\n${found.join('\n')}` : 'Nothing left to fix.'].join('\n');
}
