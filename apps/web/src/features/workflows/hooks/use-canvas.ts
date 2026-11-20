import { createContext, use, useCallback, useMemo, useRef } from 'react';
import { useReactFlow, type Edge, type EdgeChange, type FinalConnectionState, type Node, type NodeChange, type Viewport } from '@xyflow/react';
import { canConnect, type ReadinessContext } from '@reno/core';
import type { Id } from '@/lib/convex';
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
  const { nodes, edges, selection, measured } = useEditor((state) => ({
    nodes: state.graph.nodes, edges: state.graph.edges, selection: state.selection, measured: state.measured,
  }));

  // Node objects stay the same while nothing about them changes, so React Flow redraws only the steps that did.
  const nodeCache = useRef(new Map<string, Node>());
  const flowNodes = useMemo(() => nodes.map((node) => {
    const selected = selection.nodes.includes(node.id);
    const size = measured[node.id];
    const previous = nodeCache.current.get(node.id);
    if (previous && previous.position === node.position && previous.selected === selected && previous.measured === size) return previous;
    const next: Node = { id: node.id, type: 'step', position: node.position, data: noData, selected, measured: size, deletable: false };
    nodeCache.current.set(node.id, next);
    return next;
  }), [nodes, selection.nodes, measured]);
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
      if (change.type === 'dimensions' && change.dimensions) sizes.push({ id: change.id, ...change.dimensions });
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
    onNodeClick: (_: unknown, node: Node) => onInspect(node.id),
    onPaneClick: () => onInspect(null),
    onMoveEnd: (_: unknown, viewport: Viewport) => actions.setViewport(viewport),
    zoomIn: () => void zoomIn({ duration: 150 }),
    zoomOut: () => void zoomOut({ duration: 150 }),
    fit: () => void fitView({ duration: 200, padding: 0.2, maxZoom: 1.1 }),
    /** Lays the steps out, then brings them all into view once React Flow has moved them. */
    tidy: () => { if (actions.tidy()) requestAnimationFrame(() => void fitView({ duration: 250, padding: 0.2, maxZoom: 1.1 })); },
  };
}
