import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useAction } from 'convex/react';
import { editableComment, type Action } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { useWorkspace } from '@/lib/workspace';

/** The same text, whatever line endings the provider sends back (GitHub returns \r\n). */
const sameText = (a: string, b: string) => a.replace(/\r\n/g, '\n').trimEnd() === b.replace(/\r\n/g, '\n').trimEnd();

/**
 * Editing a comment in place. With the text already on screen (`open(known)`), the editor opens at once and the latest
 * version loads behind it: if the comment changed since and nothing was typed yet, the editor quietly shows the latest;
 * if something was typed, it says so and offers the latest, so a newer edit is never overwritten. Without known text
 * (a Slack message, whose editable form differs), the current text loads in place first.
 */
export function useCommentEdit(item: Action, connected: boolean, workspaceId?: Id<'workspaces'>) {
  const prepare = useAction(api.inbox.commentEdits.prepare);
  const update = useAction(api.inbox.commentEdits.save);
  const { toast } = useWorkspace();
  const noun = item.app === 'slack' ? 'Message' : 'Comment';
  const [draft, setDraft] = useState<string>();
  // What the editor opened with, and a count that remounts it when it switches to a newer version.
  const [start, setStart] = useState<string>();
  const [revision, setRevision] = useState(0);
  // The comment changed after the editor opened, and the person had already typed.
  const [stale, setStale] = useState(false);
  // The editor says when it can't edit this text without changing its formatting: then there is only Cancel.
  const [editable, setEditable] = useState(true);
  const scope = { id: item.id, workspaceId };
  const show = (body: string) => { setStart(body); setDraft(body); setRevision((count) => count + 1); setStale(false); };
  const load = useMutation({
    mutationFn: () => prepare(scope),
    onSuccess: ({ body }) => {
      if (start === undefined || draft === undefined) { setDraft(body); return; }
      if (sameText(body, start)) return;
      if (draft === start) show(body);
      else setStale(true);
    },
  });
  const save = useMutation({
    mutationFn: ({ body, version }: { body: string; version: string }) => update({ ...scope, body, version }),
    onSuccess: () => { setDraft(undefined); setStart(undefined); toast(`${noun} updated`); },
  });
  const current = save.data && save.data.at > Math.max(item.commentEdit?.at ?? 0, item.agentEdit?.at ?? 0) ? save.data : item.commentEdit;
  const canEdit = connected && Boolean(editableComment(item));
  const original = load.data;
  const changed = (text?: string) => Boolean(text?.trim()) && !(original && sameText(text!, original.body));
  return {
    canEdit, current, draft, setDraft, saving: save.isPending, editable, setEditable, revision, stale,
    /** Loading in place before the editor shows: only without text already on screen. */
    loading: load.isPending && start === undefined,
    /** Checking for a newer version while the editor is already open. */
    syncing: load.isPending && start !== undefined,
    canSave: editable && !stale && Boolean(original) && changed(draft) && !save.isPending && canEdit,
    loadError: load.error ? readableError(load.error, `Reno couldn’t open this ${noun.toLowerCase()} for editing.`) : undefined,
    saveError: save.error ? readableError(save.error, `Reno couldn’t confirm the edit. Check the original ${noun.toLowerCase()} before retrying.`) : undefined,
    /** `known`: the text on screen, so the editor opens at once. */
    open: (known?: string) => {
      save.reset(); setEditable(true); setStale(false);
      if (known !== undefined) { setStart(known); setDraft(known); setRevision((count) => count + 1); }
      load.mutate();
    },
    /** After a newer version arrived over what was typed: show the latest instead. */
    useLatest: () => { if (original) show(original.body); },
    cancel: () => { load.reset(); save.reset(); setDraft(undefined); setStart(undefined); setStale(false); setEditable(true); },
    submit: () => {
      if (editable && canEdit && !stale && original && changed(draft) && !save.isPending) save.mutate({ body: draft!, version: original.version });
    },
    copy: async (body: string) => {
      try { await navigator.clipboard.writeText(body); toast(`${noun} copied`); }
      catch { toast(`Reno couldn’t copy the ${noun.toLowerCase()}`); }
    },
  };
}
