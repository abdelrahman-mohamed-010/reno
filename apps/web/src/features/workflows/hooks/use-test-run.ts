import { useEffect, useMemo, useState } from 'react';
import { useAction, useQuery } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import { previousScheduledRun, triggerNode } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { useWorkspace } from '@/lib/workspace';
import { toDefinition } from '../store/editor-store';
import { useEditor, useEditorStore } from './use-editor';

type Candidate = FunctionReturnType<typeof api.workflows.test.candidates>[number];
export type TestResult = FunctionReturnType<typeof api.workflows.test.run>;
export type TestAnswer = 'approved' | 'declined' | 'expired';

/**
 * Testing the workflow as it is in the editor, saved or not, on a recent event. The result shows on the canvas too
 * (each step's mark) until the panel closes. Nothing is sent or changed.
 */
export function useTestRun(workflowId: Id<'workflows'>) {
  const store = useEditorStore();
  const { workspaceId, toast } = useWorkspace();
  const trigger = useEditor((state) => triggerNode(state.graph));
  const asks = useEditor((state) => state.graph.nodes.some((node) => node.type === 'logic.approval'));
  const nodes = useEditor((state) => state.graph.nodes);
  const [now] = useState(() => Date.now());
  const found = useQuery(api.workflows.test.candidates, trigger && trigger.type !== 'trigger.schedule' ? { workspaceId, trigger } : 'skip');
  // A schedule has no events to pick: it tests "now", over the period its next run would cover.
  const candidates: Candidate[] | undefined = useMemo(() => trigger?.type === 'trigger.schedule'
    ? [{ title: 'Now', detail: 'What a run now would cover', at: now, matches: true, event: { type: 'schedule', at: now, since: previousScheduledRun(trigger.settings, now) } }]
    : found, [trigger, found, now]);
  const [picked, setPicked] = useState(0);
  const [answer, setAnswer] = useState<TestAnswer>('approved');
  const [result, setResult] = useState<TestResult | null>(null);
  const [running, setRunning] = useState(false);
  const run = useAction(api.workflows.test.run);

  // The marks on the canvas belong to this panel: they go when it closes.
  useEffect(() => () => store.getState().actions.setRunView(null), [store]);

  async function start() {
    const candidate = candidates?.[picked];
    if (!candidate) return;
    setRunning(true);
    try {
      const state = store.getState();
      const tested = await run({ workspaceId, workflowId, workflowName: state.name, definition: toDefinition(state.graph), event: candidate.event, answer });
      setResult(tested);
      state.actions.setRunView(Object.fromEntries(tested.steps.map(({ nodeId, status }) => [nodeId, status])));
    } catch (error) { toast(readableError(error)); }
    finally { setRunning(false); }
  }
  return {
    candidates, picked, answer, asks, result, running,
    labelOf: (nodeId: string) => nodes.find((node) => node.id === nodeId),
    pick: (index: number) => { setPicked(index); setResult(null); store.getState().actions.setRunView(null); },
    setAnswer, start,
  };
}
