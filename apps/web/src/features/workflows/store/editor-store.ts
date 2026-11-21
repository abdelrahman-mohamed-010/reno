// The workflow editor's state: the graph, selection, viewport and history, in one store per open workflow.
// Pure state and rules; no React, no network. Components read it through selectors (hooks/use-editor.ts) so each one
// re-renders only when what it uses changes.
import { createStore } from 'zustand/vanilla';
import {
  canConnect, defaultNodeSettings, graphLimits, isTrigger, nodeSpecs, noteSize, tidyLayout, triggerNode,
  type Connection, type NodeSettings, type NodeType, type WorkflowDefinition, type WorkflowEdge, type WorkflowIssue, type WorkflowNode, type WorkflowNote,
} from '@reno/core';

/** How a step went in the run shown on the canvas. */
export type StepRunState = 'done' | 'failed' | 'skipped' | 'waiting' | 'running' | 'canceled';

/** The steps and their connections, and the sticky notes beside them (which never run). */
export type Graph = { nodes: WorkflowNode[]; edges: WorkflowEdge[]; notes: WorkflowNote[] };
export type Selection = { nodes: string[]; edges: string[] };
export type Viewport = { x: number; y: number; zoom: number };
export type ClipboardPayload = { kind: 'reno-workflow-steps'; nodes: WorkflowNode[]; edges: WorkflowEdge[] };

/** How long consecutive edits to the same thing count as one undo step. */
export const coalesceWindow = 1_000;
/** How many undo steps are kept. */
export const historyLimit = 100;
export const nodeSpacing = 260;

export type EditorState = {
  graph: Graph;
  name: string;
  selection: Selection;
  viewport: Viewport;
  /** Measured node sizes from the canvas. Not part of the graph or its history. */
  measured: Record<string, { width: number; height: number }>;
  past: Graph[];
  future: Graph[];
  /** The graph before the drag in progress, so a whole drag is one undo step. */
  dragStart: Graph | null;
  /** The last coalescing edit, such as typing in one field or nudging the same steps. */
  lastEdit: { key: string; at: number } | null;
  /** What the server has: the graph and name last saved, and its revision. */
  saved: { graph: Graph; name: string; revision: number };
  /** What stops the workflow from being turned on, checked as the graph changes. */
  issues: WorkflowIssue[];
  /** A run shown on the canvas: how each step went. */
  runView: Record<string, StepRunState> | null;
};

export type EditorActions = {
  load(definition: WorkflowDefinition, name: string, revision: number): void;
  setName(name: string): void;
  markSaved(graph: Graph, name: string, revision: number): void;
  /** `settings` fills some of the new step's settings, such as the default Slack destination. */
  addNode(type: NodeType, position?: { x: number; y: number }, from?: { source: string; sourceHandle: string }, settings?: object): string;
  /** Swaps the trigger for another, in one undo step, keeping its place and connections (every trigger has one output). */
  replaceTrigger(type: NodeType): string;
  updateSettings<T extends NodeType>(id: string, settings: NodeSettings<T>, coalesceKey?: string): void;
  renameNode(id: string, name: string): void;
  connect(connection: Connection): { ok: true } | { ok: false; reason: string };
  removeSelected(): void;
  remove(nodes: string[], edges: string[]): void;
  select(selection: Partial<Selection>, additive?: boolean): void;
  selectAll(): void;
  clearSelection(): void;
  beginDrag(): void;
  dragTo(positions: { id: string; x: number; y: number }[]): void;
  endDrag(): void;
  nudge(dx: number, dy: number): void;
  /** "Tidy up": lays every step out left to right, in one undo step. Returns whether anything moved. */
  tidy(): boolean;
  /** Replaces every step with another graph, such as the AI builder's draft, in one undo step. Notes stay. */
  replaceGraph(definition: WorkflowDefinition): void;
  /** A new, empty sticky note, selected. Undefined at the note limit. */
  addNote(position: { x: number; y: number }): string | undefined;
  updateNote(id: string, text: string): void;
  /** While resizing: like a drag, the whole resize is one undo step (beginDrag, endDrag). */
  resizeNote(id: string, size: { width: number; height: number }, position?: { x: number; y: number }): void;
  setMeasured(sizes: { id: string; width: number; height: number }[]): void;
  setViewport(viewport: Viewport): void;
  undo(): void;
  redo(): void;
  copy(): ClipboardPayload | null;
  paste(payload: ClipboardPayload, at?: { x: number; y: number }): { pasted: number; skippedTrigger: boolean };
  setIssues(issues: WorkflowIssue[]): void;
  setRunView(runView: Record<string, StepRunState> | null): void;
};

export type EditorStore = ReturnType<typeof createEditorStore>;

const emptyGraph: Graph = { nodes: [], edges: [], notes: [] };
const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id, index) => id === b[index]);

/** The next free `n<number>` ID. */
function nextNodeId(nodes: { id: string }[], taken = new Set<string>()) {
  let highest = 0;
  for (const { id } of nodes) {
    const match = /^n(\d+)$/.exec(id);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  let next = highest + 1;
  while (taken.has(`n${next}`)) next += 1;
  return `n${next}`;
}
export const edgeId = ({ source, sourceHandle, target }: Connection) => `${source}:${sourceHandle}:${target}`;

/** The next free `note-<number>` ID. Notes have their own IDs, so a step and a note never share one. */
function nextNoteId(notes: { id: string }[]) {
  const highest = Math.max(0, ...notes.map(({ id }) => Number(/^note-(\d+)$/.exec(id)?.[1] ?? 0)));
  return `note-${highest + 1}`;
}

export const isNoteId = (id: string) => id.startsWith('note-');

/** A spot to the right of `from` that no other step covers. */
/** How far apart the steps after one step's different outputs go, top to bottom in the order of its outputs. */
export const branchSpacing = 170;

/** Where a new step goes: after the step it follows, level with the output it comes from, on the first free spot. */
function placeAfter(graph: Graph, from?: WorkflowNode, port?: string) {
  const outputs = from ? nodeSpecs[from.type].outputs : [];
  const index = Math.max(0, outputs.findIndex(({ id }) => id === port));
  const offset = outputs.length > 1 ? Math.round((index - (outputs.length - 1) / 2) * branchSpacing) : 0;
  const start = from ? { x: from.position.x + nodeSpacing, y: from.position.y + offset } : { x: 80, y: 200 };
  const taken = (point: { x: number; y: number }) => graph.nodes.some(({ position }) => Math.abs(position.x - point.x) < 120 && Math.abs(position.y - point.y) < 100);
  const point = { ...start };
  while (taken(point)) point.y += 140;
  return point;
}

export function createEditorStore({ now = () => Date.now() }: { now?: () => number } = {}) {
  return createStore<EditorState & { actions: EditorActions }>()((set, get) => {
    /** Replaces the graph and records the previous one, unless it continues the same coalescing edit. */
    function commit(next: Graph, coalesceKey?: string, selection?: Selection) {
      const { graph, past, lastEdit } = get();
      if (next === graph) return;
      const at = now();
      const continuing = coalesceKey !== undefined && lastEdit?.key === coalesceKey && at - lastEdit.at < coalesceWindow;
      set({
        graph: next, future: [],
        past: continuing ? past : [...past, graph].slice(-historyLimit),
        lastEdit: coalesceKey === undefined ? null : { key: coalesceKey, at },
        ...(selection && { selection }),
      });
    }
    const keepSelection = (graph: Graph, selection: Selection): Selection => ({
      nodes: selection.nodes.filter((id) => graph.nodes.some((node) => node.id === id) || graph.notes.some((note) => note.id === id)),
      edges: selection.edges.filter((id) => graph.edges.some((edge) => edge.id === id)),
    });

    const actions: EditorActions = {
      load(definition, name, revision) {
        const graph = { nodes: definition.nodes, edges: definition.edges, notes: definition.notes ?? [] };
        set({ graph, name, past: [], future: [], dragStart: null, lastEdit: null, selection: { nodes: [], edges: [] }, saved: { graph, name, revision } });
      },
      setName(name) { set({ name }); },
      markSaved(graph, name, revision) { set({ saved: { graph, name, revision } }); },

      addNode(type, position, from, settings) {
        const { graph } = get();
        const id = nextNodeId(graph.nodes);
        const source = from && graph.nodes.find((node) => node.id === from.source);
        const node = { id, type, position: position ?? placeAfter(graph, source, from?.sourceHandle), settings: { ...defaultNodeSettings(type), ...settings } } as WorkflowNode;
        let next: Graph = { ...graph, nodes: [...graph.nodes, node] };
        if (from && source) {
          const connection = { source: from.source, sourceHandle: from.sourceHandle, target: id };
          if (canConnect(next, connection).ok) next = { ...next, edges: [...next.edges, { id: edgeId(connection), ...connection }] };
        }
        commit(next, undefined, { nodes: [id], edges: [] });
        return id;
      },

      replaceTrigger(type) {
        const { graph } = get();
        const current = triggerNode(graph);
        if (!current || !isTrigger(type)) return actions.addNode(type);
        const node = { id: current.id, position: current.position, type, settings: defaultNodeSettings(type) } as WorkflowNode;
        commit({ ...graph, nodes: graph.nodes.map((candidate) => candidate.id === current.id ? node : candidate) }, undefined, { nodes: [current.id], edges: [] });
        return current.id;
      },

      updateSettings(id, settings, coalesceKey) {
        const { graph } = get();
        const nodes = graph.nodes.map((node) => node.id === id ? { ...node, settings } as WorkflowNode : node);
        commit({ ...graph, nodes }, coalesceKey && `settings:${id}:${coalesceKey}`);
      },

      renameNode(id, name) {
        const { graph } = get();
        const trimmed = name.slice(0, 80);
        const nodes = graph.nodes.map((node) => node.id === id ? { ...node, name: trimmed || undefined } : node);
        commit({ ...graph, nodes }, `name:${id}`);
      },

      connect(connection) {
        const { graph } = get();
        const result = canConnect(graph, connection);
        if (!result.ok) return result;
        commit({ ...graph, edges: [...graph.edges, { id: edgeId(connection), ...connection }] }, undefined, { nodes: [], edges: [edgeId(connection)] });
        return { ok: true };
      },

      remove(nodeIds, edgeIds) {
        const { graph, selection } = get();
        if (!nodeIds.length && !edgeIds.length) return;
        const nodes = graph.nodes.filter((node) => !nodeIds.includes(node.id));
        const edges = graph.edges.filter((edge) => !edgeIds.includes(edge.id) && !nodeIds.includes(edge.source) && !nodeIds.includes(edge.target));
        const next = { nodes, edges, notes: graph.notes.filter((note) => !nodeIds.includes(note.id)) };
        commit(next, undefined, keepSelection(next, selection));
      },
      removeSelected() {
        const { selection } = get();
        actions.remove(selection.nodes, selection.edges);
      },

      select(selection, additive) {
        const current = get().selection;
        const nodes = selection.nodes ?? (additive ? current.nodes : []);
        const edges = selection.edges ?? (additive ? current.edges : []);
        const next = additive
          ? { nodes: [...new Set([...current.nodes, ...nodes])], edges: [...new Set([...current.edges, ...edges])] }
          : { nodes, edges };
        if (sameIds(next.nodes, current.nodes) && sameIds(next.edges, current.edges)) return;
        set({ selection: next });
      },
      selectAll() {
        const { graph } = get();
        set({ selection: { nodes: [...graph.nodes, ...graph.notes].map(({ id }) => id), edges: graph.edges.map(({ id }) => id) } });
      },
      clearSelection() {
        if (get().selection.nodes.length || get().selection.edges.length) set({ selection: { nodes: [], edges: [] } });
      },

      beginDrag() { if (!get().dragStart) set({ dragStart: get().graph }); },
      dragTo(positions) {
        const { graph } = get();
        const moved = new Map(positions.map(({ id, x, y }) => [id, { x, y }]));
        const nodes = graph.nodes.map((node) => {
          const position = moved.get(node.id);
          return position && (position.x !== node.position.x || position.y !== node.position.y) ? { ...node, position } : node;
        });
        const notes = graph.notes.map((note) => {
          const position = moved.get(note.id);
          return position && (position.x !== note.position.x || position.y !== note.position.y) ? { ...note, position } : note;
        });
        if (nodes.some((node, index) => node !== graph.nodes[index]) || notes.some((note, index) => note !== graph.notes[index])) set({ graph: { ...graph, nodes, notes } });
      },
      endDrag() {
        const { dragStart, graph, past } = get();
        if (!dragStart) return;
        // One drag, one undo step: the graph from before the drag goes into history once, if anything moved.
        set({ dragStart: null, lastEdit: null, ...(dragStart !== graph && { past: [...past, dragStart].slice(-historyLimit), future: [] }) });
      },
      nudge(dx, dy) {
        const { graph, selection } = get();
        if (!selection.nodes.length) return;
        const move = <T extends { id: string; position: { x: number; y: number } }>(item: T): T => selection.nodes.includes(item.id)
          ? { ...item, position: { x: item.position.x + dx, y: item.position.y + dy } } : item;
        commit({ ...graph, nodes: graph.nodes.map(move), notes: graph.notes.map(move) }, `nudge:${selection.nodes.join(',')}`);
      },

      tidy() {
        const { graph } = get();
        const positions = tidyLayout(graph);
        let moved = false;
        const nodes = graph.nodes.map((node) => {
          const next = positions.get(node.id);
          if (!next || (next.x === node.position.x && next.y === node.position.y)) return node;
          moved = true;
          return { ...node, position: next };
        });
        if (moved) commit({ ...graph, nodes });
        return moved;
      },

      replaceGraph(definition) {
        commit({ nodes: definition.nodes, edges: definition.edges, notes: get().graph.notes }, undefined, { nodes: [], edges: [] });
      },

      addNote(position) {
        const { graph } = get();
        if (graph.notes.length >= graphLimits.notes) return undefined;
        const id = nextNoteId(graph.notes);
        commit({ ...graph, notes: [...graph.notes, { id, position, size: { ...noteSize }, text: '' }] }, undefined, { nodes: [id], edges: [] });
        return id;
      },
      updateNote(id, text) {
        const { graph } = get();
        commit({ ...graph, notes: graph.notes.map((note) => note.id === id ? { ...note, text: text.slice(0, 4000) } : note) }, `note:${id}`);
      },
      resizeNote(id, size, position) {
        const { graph } = get();
        const width = Math.round(Math.min(1200, Math.max(160, size.width)));
        const height = Math.round(Math.min(1200, Math.max(80, size.height)));
        set({ graph: { ...graph, notes: graph.notes.map((note) => note.id === id ? { ...note, size: { width, height }, ...(position && { position }) } : note) } });
      },

      setMeasured(sizes) {
        const measured = { ...get().measured };
        let changed = false;
        for (const { id, width, height } of sizes) {
          if (measured[id]?.width === width && measured[id]?.height === height) continue;
          measured[id] = { width, height };
          changed = true;
        }
        if (changed) set({ measured });
      },
      setViewport(viewport) { set({ viewport }); },

      undo() {
        const { past, future, graph, selection } = get();
        const previous = past.at(-1);
        if (!previous) return;
        set({ graph: previous, past: past.slice(0, -1), future: [graph, ...future], lastEdit: null, dragStart: null, selection: keepSelection(previous, selection) });
      },
      redo() {
        const { past, future, graph, selection } = get();
        const next = future[0];
        if (!next) return;
        set({ graph: next, past: [...past, graph], future: future.slice(1), lastEdit: null, dragStart: null, selection: keepSelection(next, selection) });
      },

      copy() {
        const { graph, selection } = get();
        if (!selection.nodes.length) return null;
        const nodes = graph.nodes.filter((node) => selection.nodes.includes(node.id));
        const edges = graph.edges.filter((edge) => selection.nodes.includes(edge.source) && selection.nodes.includes(edge.target));
        return { kind: 'reno-workflow-steps', nodes, edges };
      },
      paste(payload, at) {
        const { graph } = get();
        // A workflow has one trigger: a pasted trigger is left out when this one already has one.
        const skippedTrigger = Boolean(triggerNode(graph)) && payload.nodes.some((node) => isTrigger(node.type));
        const nodes = payload.nodes.filter((node) => nodeSpecs[node.type] && !(skippedTrigger && isTrigger(node.type)))
          .slice(0, Math.max(0, graphLimits.nodes - graph.nodes.length));
        if (!nodes.length) return { pasted: 0, skippedTrigger };
        const left = Math.min(...nodes.map(({ position }) => position.x));
        const top = Math.min(...nodes.map(({ position }) => position.y));
        const offset = at ? { x: at.x - left, y: at.y - top } : { x: 40, y: 40 };
        const ids = new Map<string, string>();
        const taken = new Set<string>();
        for (const node of nodes) {
          const id = nextNodeId([...graph.nodes, ...[...taken].map((value) => ({ id: value }))], taken);
          ids.set(node.id, id);
          taken.add(id);
        }
        const added = nodes.map((node) => ({ ...node, id: ids.get(node.id)!, position: { x: node.position.x + offset.x, y: node.position.y + offset.y } }));
        const next: Graph = { ...graph, nodes: [...graph.nodes, ...added] };
        const edges: WorkflowEdge[] = [];
        for (const edge of payload.edges) {
          const source = ids.get(edge.source);
          const target = ids.get(edge.target);
          if (!source || !target) continue;
          const connection = { source, sourceHandle: edge.sourceHandle, target };
          if (canConnect({ ...next, edges: [...next.edges, ...edges] }, connection).ok) edges.push({ id: edgeId(connection), ...connection });
        }
        commit({ ...next, edges: [...next.edges, ...edges] }, undefined, { nodes: added.map(({ id }) => id), edges: edges.map(({ id }) => id) });
        return { pasted: added.length, skippedTrigger };
      },
      setIssues(issues) {
        const current = get().issues;
        if (current.length === issues.length && current.every((issue, index) => issue.message === issues[index].message && issue.nodeId === issues[index].nodeId && issue.field === issues[index].field)) return;
        set({ issues });
      },
      setRunView(runView) { set({ runView }); },
    };

    return {
      graph: emptyGraph, name: '', selection: { nodes: [], edges: [] }, viewport: { x: 0, y: 0, zoom: 1 }, measured: {},
      past: [], future: [], dragStart: null, lastEdit: null, saved: { graph: emptyGraph, name: '', revision: 0 }, issues: [], runView: null, actions,
    };
  });
}

/** Whether the editor has changes the server doesn't have. Undoing back to the saved graph counts as no change. */
export const isDirty = (state: EditorState) => state.graph !== state.saved.graph || state.name !== state.saved.name;
export const toDefinition = (graph: Graph): WorkflowDefinition =>
  ({ version: 1, nodes: graph.nodes, edges: graph.edges, ...(graph.notes.length > 0 && { notes: graph.notes }) });
export const isClipboardPayload = (value: unknown): value is ClipboardPayload =>
  Boolean(value && typeof value === 'object' && (value as ClipboardPayload).kind === 'reno-workflow-steps'
    && Array.isArray((value as ClipboardPayload).nodes) && Array.isArray((value as ClipboardPayload).edges));
