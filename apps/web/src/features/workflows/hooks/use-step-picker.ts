import { useMemo, useState } from 'react';
import { useReactFlow, useStoreApi } from '@xyflow/react';
import { graphLimits, isTrigger, nodeSpecs, triggerNode, type NodeType } from '@reno/core';
import { useWorkspace } from '@/lib/workspace';
import { blockedBy, pickerGroups } from '../nodes/registry';
import { useEditorEnvironment, type AddFrom } from './use-canvas';
import { useEditor, useEditorActions, useEditorStore } from './use-editor';

/**
 * The step picker: search, and adding a step. A step added from an output, or while one step is selected, goes after
 * it, connected; otherwise it goes where the person is looking. A workflow has one trigger: picking another swaps it.
 */
export function useStepPicker({ from, onAdded }: { from: AddFrom | null; onAdded: (id: string) => void }) {
  const [query, setQuery] = useState('');
  const store = useEditorStore();
  const actions = useEditorActions();
  const { readiness } = useEditorEnvironment();
  const { screenToFlowPosition, setCenter } = useReactFlow();
  const view = useStoreApi();
  const { toast, snapshot } = useWorkspace();
  // New Slack steps send to the default destination from Automation settings, unless Slack moved to another workspace.
  const slack = snapshot.settings.workflowSlack;
  const defaults = (type: NodeType) => type === 'act.slack' && slack && (!slack.team || !readiness.slackTeam || slack.team === readiness.slackTeam) ? { to: slack } : undefined;
  const current = useEditor((state) => triggerNode(state.graph)?.type);
  const hasTrigger = Boolean(current);
  // With a trigger in place, steps come first and the other triggers last, offered as a swap.
  const groups = useMemo(() => {
    const all = pickerGroups(query).map((group) => ({
      ...group, items: group.items.filter((item) => item.type !== current)
        .map((item) => ({ ...item, blocked: blockedBy(item.type, readiness), replaces: hasTrigger && isTrigger(item.type) })),
    })).filter((group) => group.items.length);
    return hasTrigger ? [...all.filter((group) => group.category !== 'trigger'), ...all.filter((group) => group.category === 'trigger')] : all;
  }, [query, readiness, hasTrigger, current]);

  /** The selected step's first output with nothing connected yet. */
  function afterSelected() {
    const { graph, selection } = store.getState();
    const node = selection.nodes.length === 1 ? graph.nodes.find((candidate) => candidate.id === selection.nodes[0]) : undefined;
    if (!node) return undefined;
    const used = new Set(graph.edges.filter((edge) => edge.source === node.id).map((edge) => edge.sourceHandle));
    const ports = nodeSpecs[node.type].outputs.map(({ id }) => id);
    return { source: node.id, sourceHandle: ports.find((port) => !used.has(port)) ?? ports[0] };
  }

  /** Pans to a new step the person can't see, keeping the zoom. */
  function reveal(id: string) {
    const node = store.getState().graph.nodes.find((candidate) => candidate.id === id);
    if (!node) return;
    const { width, height, transform: [x, y, zoom] } = view.getState();
    const left = node.position.x * zoom + x;
    const top = node.position.y * zoom + y;
    if (left < 0 || top < 0 || left + 172 * zoom > width || top + 120 * zoom > height) {
      void setCenter(node.position.x + 86, node.position.y + 50, { zoom, duration: 200 });
    }
  }

  function add(type: NodeType) {
    if (isTrigger(type)) {
      const id = hasTrigger ? actions.replaceTrigger(type) : actions.addNode(type, { x: 80, y: 200 });
      onAdded(id);
      return;
    }
    if (store.getState().graph.nodes.length >= graphLimits.nodes) { toast(`A workflow can have up to ${graphLimits.nodes} steps.`); return; }
    const source = from ?? afterSelected();
    const center = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    const position = from?.at ?? (source ? undefined : { x: Math.round(center.x - 86), y: Math.round(center.y - 40) });
    const id = actions.addNode(type, position, source && { source: source.source, sourceHandle: source.sourceHandle }, defaults(type));
    reveal(id);
    onAdded(id);
  }

  return { query, setQuery, groups, add, connecting: Boolean(from) };
}
