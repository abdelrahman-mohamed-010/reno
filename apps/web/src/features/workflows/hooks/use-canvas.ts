import { createContext, use, useCallback, useMemo, useRef } from 'react';
import { useReactFlow, type Edge, type EdgeChange, type FinalConnectionState, type Node, type NodeChange, type Viewport } from '@xyflow/react';
import { canConnect, noteSize, type ReadinessContext } from '@reno/core';
import type { Id } from '@/lib/convex';
import { isNoteId } from '../store/editor-store';
import { useEditor, useEditorActions, useEditorStore } from './use-editor';

/** What steps need to know about the workspace while drawing. */
export type EditorEnvironment = { readiness: ReadinessContext; workspaceId?: Id<'workspaces'>; timeZone: string; readOnly: boolean };
export const EditorEnvironmentContext = createContext<EditorEnvironment | null>(null);
export function useEditorEnvironment() {
  const value = use(EditorEnvironmentContext);
  if (!value) throw new Error('The workflow editor is unavailable.');
  return value;
}

/** Where a new step comes from: an output dragged onto empty canvas, or the step picker. */
export type AddFrom = { source: string; sourceHandle: string; at?: { x: number; y: number } };

/** Opens the step picker for an output, from the "+" at its end. Absent while the workflow can't be edited. */
export const AddStepContext = createContext<((from: AddFrom) => void) | null>(null);

const noData = {};

/** The editor graph as React Flow nodes and edges, and the handlers that feed changes back into the store. */
export function useCanvas({ onInspect, onPick, onProblem }: {
  onInspect: (id: string | null) => void; onPick: (from: AddFrom) => void; onProblem: (message: string) => void;
}) {
  const store = useEditorStore();
  const actions = useEditorActions();
  const { readOnly } = useEditorEnvironment();
  const { screenToFlowPosition, zoomIn, zoomOut, fitView } = useReactFlow();
  const { nodes, edges, notes, selection, measured } = useEditor((state) => ({
    nodes: state.graph.nodes, edges: state.graph.edges, notes: state.graph.notes, selection: state.selection, measured: state.measured,
  }));
  const container = useRef<HTMLDivElement>(null);

  // Node objects stay the same while nothing about them changes, so React Flow redraws only the steps that did.
  const nodeCache = useRef(new Map<string, Node>());
  const stepNodes = useMemo(() => nodes.map((node) => {
    const selected = selection.nodes.includes(node.id);
    const size = measured[node.id];
    const previous = nodeCache.current.get(node.id);
    if (previous && previous.position === node.position && previous.selected === selected && previous.measured === size) return previous;
    const next: Node = { id: node.id, type: 'step', position: node.position, data: noData, selected, measured: size, deletable: false };
    nodeCache.current.set(node.id, next);
    return next;
  }), [nodes, selection.nodes, measured]);
  // Notes sit behind the steps, at the size they were given.
  const noteNodes = useMemo(() => notes.map((note) => {
    const selected = selection.nodes.includes(note.id);
    const previous = nodeCache.current.get(note.id);
    if (previous && previous.position === note.position && previous.selected === selected
      && previous.width === note.size.width && previous.height === note.size.height) return previous;
    const next: Node = {
      id: note.id, type: 'note', position: note.position, data: noData, selected, width: note.size.width, height: note.size.height,
      deletable: false, zIndex: -1,
    };
    nodeCache.current.set(note.id, next);
    return next;
  }), [notes, selection.nodes]);
  const flowNodes = useMemo(() => [...noteNodes, ...stepNodes], [noteNodes, stepNodes]);
  const flowEdges = useMemo(() => edges.map((edge): Edge => ({
    id: edge.id, source: edge.source, sourceHandle: edge.sourceHandle, target: edge.target, targetHandle: 'in', type: 'step',
    selected: selection.edges.includes(edge.id), deletable: false,
  })), [edges, selection.edges]);

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    const positions: { id: string; x: number; y: number }[] = [];
    const sizes: { id: string; width: number; height: number }[] = [];
    const selected = new Set(store.getState().selection.nodes);
    let selecting = false;
    for (const change of changes) {
      if (change.type === 'position' && change.position && !readOnly) positions.push({ id: change.id, ...change.position });
      // A note being resized takes its new size; anything else is a measurement.
      if (change.type === 'dimensions' && change.dimensions && isNoteId(change.id) && change.resizing !== undefined) {
        if (!readOnly) actions.resizeNote(change.id, change.dimensions);
      } else if (change.type === 'dimensions' && change.dimensions) sizes.push({ id: change.id, ...change.dimensions });
      if (change.type === 'select') {
        selecting = true;
        if (change.selected) selected.add(change.id); else selected.delete(change.id);
      }
    }
    if (positions.length) actions.dragTo(positions);
    if (sizes.length) actions.setMeasured(sizes);
    if (selecting) actions.select({ nodes: [...selected], edges: store.getState().selection.edges });
  }, [actions, store, readOnly]);

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    const selected = new Set(store.getState().selection.edges);
    let selecting = false;
    for (const change of changes) {
      if (change.type !== 'select') continue;
      selecting = true;
      if (change.selected) selected.add(change.id); else selected.delete(change.id);
    }
    if (selecting) actions.select({ nodes: store.getState().selection.nodes, edges: [...selected] });
  }, [actions, store]);

  const isValidConnection = useCallback((connection: Edge | { source: string; target: string; sourceHandle?: string | null; targetHandle?: string | null }) =>
    !readOnly && connection.targetHandle === 'in' && Boolean(connection.sourceHandle) &&
    canConnect(store.getState().graph, { source: connection.source, sourceHandle: connection.sourceHandle ?? '', target: connection.target }).ok,
  [store, readOnly]);

  return {
    nodes: flowNodes, edges: flowEdges, onNodesChange, onEdgesChange, isValidConnection,
    onConnect: (connection: { source: string; target: string; sourceHandle: string | null }) => {
      const result = actions.connect({ source: connection.source, sourceHandle: connection.sourceHandle ?? '', target: connection.target });
      if (!result.ok) onProblem(result.reason);
    },
    /** An output dropped on empty canvas opens the picker; the new step connects to it. */
    onConnectEnd: (event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
      if (readOnly || state.isValid || state.toNode || state.fromHandle?.type !== 'source' || !state.fromNode) return;
      const point = 'changedTouches' in event ? event.changedTouches[0] : event;
      onPick({ source: state.fromNode.id, sourceHandle: state.fromHandle.id ?? 'main', at: screenToFlowPosition({ x: point.clientX, y: point.clientY }) });
    },
    onNodeDragStart: () => actions.beginDrag(),
    onNodeDragStop: () => actions.endDrag(),
    onNodeClick: (_: unknown, node: Node) => onInspect(isNoteId(node.id) ? null : node.id),
    container,
    /** A new note in the middle of what's on screen, ready to write in. */
    addNote: () => {
      const box = container.current?.getBoundingClientRect();
      const middle = box ? screenToFlowPosition({ x: box.left + box.width / 2, y: box.top + box.height / 2 }) : { x: 80, y: 80 };
      const snap = (value: number) => Math.round(value / 10) * 10;
      const { graph } = store.getState();
      // A step with its label takes about 180 by 140; a note takes its own size. The first free spot near the middle wins.
      const boxes = [...graph.nodes.map(({ position }) => ({ ...position, width: 180, height: 140 })),
        ...graph.notes.map(({ position, size }) => ({ ...position, ...size }))];
      const free = (x: number, y: number) => boxes.every((box) =>
        x + noteSize.width <= box.x || box.x + box.width <= x || y + noteSize.height <= box.y || box.y + box.height <= y);
      const start = { x: middle.x - noteSize.width / 2, y: middle.y - noteSize.height / 2 };
      const offsets = [0, ...Array.from({ length: 12 }, (_, index) => (index % 2 ? 1 : -1) * Math.ceil((index + 1) / 2) * 60)];
      const y = offsets.map((offset) => start.y + offset).find((candidate) => free(start.x, candidate)) ?? start.y;
      const id = actions.addNote({ x: snap(start.x), y: snap(y) });
      if (!id) onProblem('A workflow can have up to 30 notes.');
    },
    onPaneClick: () => onInspect(null),
    onMoveEnd: (_: unknown, viewport: Viewport) => actions.setViewport(viewport),
    zoomIn: () => void zoomIn({ duration: 150 }),
    zoomOut: () => void zoomOut({ duration: 150 }),
    fit: () => void fitView({ duration: 200, padding: 0.2, maxZoom: 1.1 }),
    /** Lays the steps out, then brings them all into view once React Flow has moved them. */
    tidy: () => { if (actions.tidy()) requestAnimationFrame(() => void fitView({ duration: 250, padding: 0.2, maxZoom: 1.1 })); },
  };
}
