import { useEffect } from 'react';
import { workflowEdge, workflowNode } from '@reno/core';
import { isOverlayTarget, isTextEntry } from '@/lib/shortcuts';
import { isClipboardPayload, isNoteId, type ClipboardPayload, type EditorStore } from '../store/editor-store';

const nudge = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as const;
const inEditor = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest('.wfEditor'));
const typing = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest('input, textarea, select, [contenteditable]'));

/** Steps copied as JSON, checked against the same schema the server uses before anything is pasted. */
function readClipboard(text: string): ClipboardPayload | null {
  try {
    const value: unknown = JSON.parse(text);
    if (!isClipboardPayload(value)) return null;
    const nodes = value.nodes.flatMap((node) => { const parsed = workflowNode.safeParse(node); return parsed.success ? [parsed.data] : []; });
    const edges = value.edges.flatMap((edge) => { const parsed = workflowEdge.safeParse(edge); return parsed.success ? [parsed.data] : []; });
    return { kind: 'reno-workflow-steps', nodes: nodes.slice(0, 40), edges: edges.slice(0, 80) };
  } catch { return null; }
}

/**
 * Editor shortcuts: Delete, select all, Escape, arrow nudges (Shift for bigger steps), undo and redo, save, duplicate,
 * and copy, cut and paste through the system clipboard. None of them act while typing in a field or a dialog is open.
 */
export function useEditorKeyboard({ store, readOnly, onEscape, onInspect, onSave, onNotice }: {
  store: EditorStore; readOnly: boolean; onEscape: () => void; onInspect: (id: string) => void; onSave: () => void; onNotice: (text: string) => void;
}) {
  useEffect(() => {
    const { actions } = store.getState();
    function onKey(event: KeyboardEvent) {
      if (isOverlayTarget(event) || isTextEntry(event)) return;
      const command = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (event.key === 'Escape') { actions.clearSelection(); onEscape(); return; }
      if (command && key === 's') { event.preventDefault(); onSave(); return; }
      if (readOnly) return;
      if (command && key === 'z') { event.preventDefault(); if (event.shiftKey) actions.redo(); else actions.undo(); return; }
      if (command && key === 'y') { event.preventDefault(); actions.redo(); return; }
      if (command && key === 'a') { event.preventDefault(); actions.selectAll(); return; }
      // Shift+Alt+T, as in n8n. event.code, because Alt changes the character on some layouts.
      if (event.shiftKey && event.altKey && event.code === 'KeyT') { event.preventDefault(); actions.tidy(); return; }
      if (command && key === 'd') {
        event.preventDefault();
        const copied = actions.copy();
        if (copied) actions.paste(copied);
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        const { selection } = store.getState();
        if (!selection.nodes.length && !selection.edges.length) return;
        event.preventDefault();
        actions.removeSelected();
        return;
      }
      if (event.key === 'Enter' && event.target instanceof Element) {
        const id = event.target.closest('.react-flow__node')?.getAttribute('data-id');
        // A note opens for writing on its own; Enter on a step opens it in the inspector.
        if (id && !isNoteId(id)) { event.preventDefault(); actions.select({ nodes: [id] }); onInspect(id); }
        return;
      }
      const direction = nudge[event.key as keyof typeof nudge];
      if (direction && store.getState().selection.nodes.length) {
        event.preventDefault();
        const step = event.shiftKey ? 50 : 10;
        actions.nudge(direction[0] * step, direction[1] * step);
      }
    }
    function onCopy(event: ClipboardEvent, cut = false) {
      if (typing(event.target) || !inEditor(document.activeElement ?? null) && document.activeElement !== document.body) return;
      const payload = actions.copy();
      if (!payload) return;
      event.preventDefault();
      event.clipboardData?.setData('text/plain', JSON.stringify(payload));
      if (cut && !readOnly) actions.removeSelected();
      onNotice(`${cut ? 'Cut' : 'Copied'} ${payload.nodes.length} step${payload.nodes.length === 1 ? '' : 's'}`);
    }
    function onPaste(event: ClipboardEvent) {
      if (readOnly || typing(event.target)) return;
      const payload = readClipboard(event.clipboardData?.getData('text/plain') ?? '');
      if (!payload) return;
      event.preventDefault();
      const { pasted, skippedTrigger } = actions.paste(payload);
      if (skippedTrigger) onNotice('A workflow has one trigger, so the copied trigger was left out.');
      else if (pasted) onNotice(`Pasted ${pasted} step${pasted === 1 ? '' : 's'}`);
    }
    const copy = (event: ClipboardEvent) => onCopy(event);
    const cut = (event: ClipboardEvent) => onCopy(event, true);
    window.addEventListener('keydown', onKey);
    document.addEventListener('copy', copy);
    document.addEventListener('cut', cut);
    document.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('copy', copy);
      document.removeEventListener('cut', cut);
      document.removeEventListener('paste', onPaste);
    };
  }, [store, readOnly, onEscape, onInspect, onSave, onNotice]);
}
