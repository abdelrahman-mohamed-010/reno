import { useMemo } from 'react';
import { isTrigger, nodeSpecs, triggerNode, type NodeSettings, type NodeType, type WorkflowNode } from '@reno/core';
import { blockedBy, entryOf, nodeLabel, toneOf } from '../nodes/registry';
import type { FormContext, NodeEntry, StepNote } from '../nodes/types';
import { useEditorEnvironment } from './use-canvas';
import { useEditor, useEditorActions } from './use-editor';

const risks = { safe: undefined, outward: 'Posts where people see it', destructive: 'Deletes or closes things' } as const;

/** The selected step's settings, notes and problems, and the changes the inspector can make. */
export function useInspector(id: string | null) {
  const { readiness, workspaceId, timeZone, readOnly } = useEditorEnvironment();
  const actions = useEditorActions();
  const node = useEditor((state) => id ? state.graph.nodes.find((candidate) => candidate.id === id) : undefined);
  const trigger = useEditor((state) => triggerNode(state.graph)?.type);
  const issues = useEditor((state) => id ? state.issues.filter((issue) => issue.nodeId === id) : []);
  return useMemo(() => {
    if (!node) return null;
    const entry = entryOf(node.type) as NodeEntry;
    const context: FormContext = {
      workspaceId, connected: readiness.connected, slackAccount: readiness.slackAccount, triggerType: trigger, timeZone,
      issues: Object.fromEntries(issues.filter((issue) => issue.field).map((issue) => [issue.field!, issue.message])),
    };
    const notes: StepNote[] = entry.notes?.(node.settings as never, context) ?? [];
    return {
      node, entry, context, notes, readOnly,
      label: nodeLabel(node), defaultLabel: entry.label, tone: toneOf(node.type),
      trigger: isTrigger(node.type), risk: risks[nodeSpecs[node.type].risk],
      blocked: blockedBy(node.type, readiness),
      /** Problems that aren't about one field, such as a missing connection. */
      problems: issues.filter((issue) => !issue.field && issue.message !== blockedBy(node.type, readiness)).map((issue) => issue.message),
      onChange: <T extends NodeType>(settings: NodeSettings<T>, coalesce?: string) => { if (!readOnly) actions.updateSettings(node.id, settings, coalesce); },
      rename: (name: string) => { if (!readOnly) actions.renameNode(node.id, name); },
      remove: () => { if (!readOnly) actions.remove([node.id], []); },
    };
  }, [node, trigger, issues, readiness, workspaceId, timeZone, readOnly, actions]);
}
export type InspectorView = NonNullable<ReturnType<typeof useInspector>>;
export type { WorkflowNode };
