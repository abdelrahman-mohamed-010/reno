import { useEditorEnvironment } from './use-canvas';
import { useEditor, useEditorActions } from './use-editor';

/** One sticky note on the canvas: its text, and writing, resizing and deleting it. */
export function useNoteView(id: string) {
  const actions = useEditorActions();
  const { readOnly } = useEditorEnvironment();
  const text = useEditor((state) => state.graph.notes.find((note) => note.id === id)?.text);
  const selected = useEditor((state) => state.selection.nodes.includes(id));
  const showingRun = useEditor((state) => Boolean(state.runView));
  if (text === undefined) return null;
  return {
    text, selected,
    // Showing a run is for reading.
    readOnly: readOnly || showingRun,
    onChange: (next: string) => actions.updateNote(id, next),
    // A whole resize is one undo step, like a drag.
    onResizeStart: () => actions.beginDrag(),
    onResizeEnd: () => actions.endDrag(),
    onDelete: () => actions.remove([id], []),
  };
}
