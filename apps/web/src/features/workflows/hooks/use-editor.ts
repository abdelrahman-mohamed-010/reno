import { createContext, use } from 'react';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/shallow';
import type { EditorActions, EditorState, EditorStore } from '../store/editor-store';

export const EditorContext = createContext<EditorStore | null>(null);

export function useEditorStore() {
  const store = use(EditorContext);
  if (!store) throw new Error('The workflow editor is unavailable.');
  return store;
}

/** Reads part of the editor state. The component re-renders only when the selected values change (shallowly). */
export function useEditor<T>(selector: (state: EditorState) => T): T {
  return useStore(useEditorStore(), useShallow(selector));
}

export function useEditorActions(): EditorActions {
  return useStore(useEditorStore(), (state) => state.actions);
}
