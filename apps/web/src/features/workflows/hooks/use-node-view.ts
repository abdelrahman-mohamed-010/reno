import { use, useMemo } from 'react';
import { isTrigger } from '@reno/core';
import type { NodeCardProps } from '@reno/ui/canvas';
import { blockedBy, entryOf, nodeLabel, nodeSummary, portsOf, toneOf } from '../nodes/registry';
import { AddStepContext, useEditorEnvironment } from './use-canvas';
import { useEditor } from './use-editor';

/** One step on the canvas. It re-renders only when this step, its selection, its problems or its run state change. */
export function useNodeView(id: string): NodeCardProps | null {
  const { readiness, readOnly } = useEditorEnvironment();
  const addStep = use(AddStepContext);
  const node = useEditor((state) => state.graph.nodes.find((candidate) => candidate.id === id));
  const selected = useEditor((state) => state.selection.nodes.includes(id));
  const problems = useEditor((state) => state.issues.filter((issue) => issue.nodeId === id).map((issue) => issue.message));
  const run = useEditor((state) => state.runView?.[id]);
  const used = useEditor((state) => state.graph.edges.filter((edge) => edge.source === id).map((edge) => edge.sourceHandle));
  const showingRun = useEditor((state) => Boolean(state.runView));
  // Showing a run is for reading: no "+" then.
  const editing = !readOnly && !showingRun && addStep;
  return useMemo(() => {
    if (!node) return null;
    const outputs = portsOf(node);
    return {
      label: nodeLabel(node), sub: nodeSummary(node), glyph: entryOf(node.type).glyph, tone: toneOf(node.type), trigger: isTrigger(node.type),
      outputs, selected, problems, blocked: blockedBy(node.type, readiness), run, connectable: !readOnly,
      open: editing ? outputs.filter((port) => !used.includes(port.id)).map((port) => port.id) : [],
      onAdd: editing ? (port: string) => editing({ source: id, sourceHandle: port }) : undefined,
    };
  }, [id, node, selected, problems, readiness, run, readOnly, used, editing]);
}
