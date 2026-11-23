import { useEffect, useRef, useState } from 'react';
import { useMutation } from 'convex/react';
import type { Action } from '@reno/core';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { useWorkspace } from '@/lib/workspace';

/** The note on an item: open it, write, then Save or Cancel. Each new `request` (the N shortcut) opens it. */
export function useItemNote(item: Action | undefined, request = 0) {
  const { workspaceId, toast } = useWorkspace();
  const saveNote = useMutation(api.inbox.notes.save);
  // What the person is writing, for one item. Another item starts closed.
  const [state, setState] = useState<{ id?: string; draft: string }>({ draft: '' });
  const [saving, setSaving] = useState(false);
  const text = item?.note?.text ?? '';
  const editing = Boolean(item && state.id === item.id);

  const open = () => { if (item) setState({ id: item.id, draft: text }); };
  const close = () => setState({ draft: '' });
  const openRef = useRef(open);
  openRef.current = open;
  const lastRequest = useRef(request);
  useEffect(() => {
    if (request === lastRequest.current) return;
    lastRequest.current = request;
    openRef.current();
  }, [request]);

  async function write(next: string) {
    if (!item) return false;
    setSaving(true);
    try {
      await saveNote({ workspaceId, actionId: item.id, text: next });
      return true;
    } catch (error) {
      toast(readableError(error));
      return false;
    } finally {
      setSaving(false);
    }
  }

  return {
    text, editing, saving, draft: state.draft,
    toggle: () => editing ? close() : open(),
    edit: open,
    change: (draft: string) => setState((current) => ({ ...current, draft })),
    cancel: close,
    save: () => void write(state.draft).then((done) => { if (done) close(); }),
    remove: () => void write('').then((done) => { if (done) toast('Note deleted'); }),
  };
}
