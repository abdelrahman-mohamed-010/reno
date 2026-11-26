import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useAction } from 'convex/react';
import { editableComment, type Action } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { useWorkspace } from '@/lib/workspace';

export function useCommentEdit(item: Action, connected: boolean, workspaceId?: Id<'workspaces'>) {
  const prepare = useAction(api.inbox.commentEdits.prepare);
  const update = useAction(api.inbox.commentEdits.save);
  const { toast } = useWorkspace();
  const noun = item.app === 'slack' ? 'Message' : 'Comment';
  const [draft, setDraft] = useState<string>();
  // The editor says when it can't edit this text without changing its formatting: then there is only Cancel.
  const [editable, setEditable] = useState(true);
  const scope = { id: item.id, workspaceId };
  const load = useMutation({
    mutationFn: () => prepare(scope),
    onSuccess: ({ body }) => setDraft(body),
  });
  const save = useMutation({
    mutationFn: ({ body, version }: { body: string; version: string }) => update({ ...scope, body, version }),
    onSuccess: () => { setDraft(undefined); toast(`${noun} updated`); },
  });
  const current = save.data && save.data.at > Math.max(item.commentEdit?.at ?? 0, item.agentEdit?.at ?? 0) ? save.data : item.commentEdit;
  const canEdit = connected && Boolean(editableComment(item));
  const original = load.data;
  return {
    canEdit, current, draft, setDraft, loading: load.isPending, saving: save.isPending, editable, setEditable,
    canSave: editable && Boolean(draft?.trim()) && draft !== original?.body && !save.isPending && canEdit,
    loadError: load.error ? readableError(load.error, `Reno couldn’t open this ${noun.toLowerCase()} for editing.`) : undefined,
    saveError: save.error ? readableError(save.error, `Reno couldn’t confirm the edit. Check the original ${noun.toLowerCase()} before retrying.`) : undefined,
    open: () => { save.reset(); setEditable(true); load.mutate(); },
    cancel: () => { load.reset(); save.reset(); setDraft(undefined); setEditable(true); },
    submit: () => {
      if (editable && canEdit && original && draft?.trim() && draft !== original.body && !save.isPending) save.mutate({ body: draft, version: original.version });
    },
    copy: async (body: string) => {
      try { await navigator.clipboard.writeText(body); toast(`${noun} copied`); }
      catch { toast(`Reno couldn’t copy the ${noun.toLowerCase()}`); }
    },
  };
}
