import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery } from 'convex/react';
import { useSearchParams } from 'react-router';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/shallow';
import { api, type Id } from '@/lib/convex';
import { useWorkspace } from '@/lib/workspace';
import { isDirty, type EditorStore, type StepRunState } from '../store/editor-store';
import type { AddFrom, EditorEnvironment } from './use-canvas';
import { useEditorKeyboard } from './use-editor-keyboard';
import { useWorkflowEditor } from './use-workflow-editor';
import { useBuilderState } from './use-builder';

const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** The steps of a run, shown on the canvas when the page opens with `?run=`. */
function useRunOverlay(store: EditorStore, workspaceId: Id<'workspaces'> | undefined, runId: string | null) {
  const detail = useQuery(api.workflows.runs.detail, runId ? { workspaceId, runId: runId as Id<'workflowRuns'> } : 'skip');
  useEffect(() => {
    const { actions } = store.getState();
    if (!runId || !detail) { actions.setRunView(null); return; }
    const states: Record<string, StepRunState> = {};
    const trigger = detail.definition.nodes.find((node) => node.type.startsWith('trigger.'));
    if (trigger) states[trigger.id] = 'done';
    for (const step of detail.steps) states[step.nodeId] = step.status;
    actions.setRunView(states);
  }, [store, runId, detail]);
  return detail;
}

/** Everything the workflow page needs: the editor, its panels and the run shown on the canvas. */
export function useEditorPage(id: Id<'workflows'>) {
  const editor = useWorkflowEditor(id);
  const { workspaceId, toast } = useWorkspace();
  const [query, setQuery] = useSearchParams();
  const runId = query.get('run');
  const run = useRunOverlay(editor.store, workspaceId, runId);
  const [inspecting, setInspecting] = useState<string | null>(null);
  const [picker, setPicker] = useState<{ from: AddFrom | null } | null>(null);
  const [deleting, setDeleting] = useState(false);
  /** A wider panel on the right: testing the workflow, or building it with Reno's AI. */
  const [side, setSide] = useState<'test' | 'builder' | null>(null);
  const toolbar = useStore(editor.store, useShallow((state) => ({
    canUndo: state.past.length > 0, canRedo: state.future.length > 0, problems: state.issues.length,
    firstProblem: state.issues[0]?.message, selected: state.selection.nodes.length + state.selection.edges.length,
    empty: state.graph.nodes.length === 0, name: state.name, dirty: isDirty(state),
  })));
  // While the builder shows its draft, the workflow underneath can't change, so applying the draft is safe.
  const builder = useBuilderState(id, side === 'builder');
  const previewing = side === 'builder' && Boolean(builder.draft);
  const environment: EditorEnvironment = useMemo(() => ({
    readiness: editor.readiness, workspaceId, timeZone: browserTimeZone(), readOnly: Boolean(runId) || previewing,
  }), [editor.readiness, workspaceId, runId, previewing]);

  const inspect = useCallback((nodeId: string | null) => { setInspecting(nodeId); if (nodeId) { setPicker(null); setSide(null); } }, []);
  const openPicker = useCallback((from: AddFrom | null = null) => { setPicker({ from }); setInspecting(null); setSide(null); }, []);
  const closePanels = useCallback(() => { setPicker(null); setInspecting(null); setSide(null); }, []);
  const openSide = useCallback((panel: 'test' | 'builder') => { setSide(panel); setPicker(null); setInspecting(null); }, []);
  useEditorKeyboard({
    store: editor.store, readOnly: environment.readOnly, onEscape: closePanels, onInspect: inspect, onSave: editor.saveNow, onNotice: toast,
  });

  return {
    editor, environment, toolbar, inspecting, picker, run, runId, deleting, side, draft: previewing ? builder.draft : null,
    inspect, openPicker, closePanels, openSide, notify: toast,
    askDelete: () => setDeleting(true), cancelDelete: () => setDeleting(false),
    closeRun: () => { const next = new URLSearchParams(query); next.delete('run'); setQuery(next, { replace: true }); },
    added: (nodeId: string) => { setPicker(null); setInspecting(nodeId); },
    undo: () => editor.store.getState().actions.undo(),
    redo: () => editor.store.getState().actions.redo(),
    removeSelected: () => editor.store.getState().actions.removeSelected(),
    rename: (name: string) => editor.store.getState().actions.setName(name),
  };
}
export type EditorPage = ReturnType<typeof useEditorPage>;
