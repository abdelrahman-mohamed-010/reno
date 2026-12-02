import { useState } from 'react';
import { useAction } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import { undoPlan, type Action } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { browserTimeZone, readerTime } from '@/lib/format';
import { useWorkspace } from '@/lib/workspace';
import { canRun, useCapabilities } from './use-capabilities';

/**
 * Undo, always confirmed, and it looks first: opening the confirm asks the provider what Undo would find (still there,
 * edited by someone since, already gone, or out of sight) and the confirm says so before anything is deleted. When Undo
 * can't run, the button stays, disabled, with why (`capability`).
 */
export function useUndo(item: Action | undefined, workspaceId?: Id<'workspaces'>) {
  const { toast } = useWorkspace();
  const capabilities = useCapabilities();
  const check = useAction(api.inbox.undo.check);
  const run = useAction(api.inbox.undo.undo);
  // The item the confirm is for: the pane stays open while the item shown changes under it.
  const [confirming, setConfirming] = useState<string>();
  const can = item ? capabilities.of(item, 'undo') : undefined;
  const found = item && undoPlan(item, readerTime());
  const plan = canRun(can) && found?.ok ? found : undefined;
  const look = useMutation({ mutationFn: (id: string) => check({ workspaceId, actionId: id, timeZone: browserTimeZone() }) });
  const undo = useMutation({
    mutationFn: ({ id, editedAt }: { id: string; editedAt?: number; done: string }) => run({ workspaceId, actionId: id, editedAt, timeZone: browserTimeZone() }),
    onSuccess: ({ note }, { done }) => { toast(note ?? done); setConfirming(undefined); },
  });
  const open = Boolean(item && confirming === item.id);
  const seen = open && look.variables === item?.id ? look.data : undefined;
  function close() {
    setConfirming(undefined);
    look.reset();
    undo.reset();
  }
  return {
    capability: can,
    plan,
    fixHref: can?.fix && capabilities.fixHref(can.fix),
    open,
    /** What Reno found when it looked, for the confirm. */
    look: seen,
    looking: open && look.isPending,
    lookError: open && look.error ? readableError(look.error, 'Reno couldn’t look at it just now, so nothing was changed. Try again.') : undefined,
    pending: undo.isPending && undo.variables?.id === item?.id,
    error: open && undo.error ? readableError(undo.error, 'Reno couldn’t undo this. Nothing was changed.') : undefined,
    setOpen: (value: boolean) => { if (!value) close(); },
    /** The button and the U key: look first and ask to confirm when Undo can run, or say why it can't. */
    ask() {
      if (!item) return;
      if (plan) {
        undo.reset();
        setConfirming(item.id);
        look.mutate(item.id);
      // Something to fix first (connect an app, add your Slack account): a small dialog says why, with the fix.
      } else if (can?.reason && (can.status === 'setup' || can.status === 'capture' || can.status === 'provider_limit')) setConfirming(item.id);
      else toast(can?.reason ?? 'There’s nothing for Reno to undo on this action.');
    },
    confirm() {
      if (!item || !plan || !seen || undo.isPending) return;
      if (seen.state !== 'ready' && seen.state !== 'edited') return;
      // An edit someone made since: the confirm named it, so Undo deletes that version and no newer one.
      undo.mutate({ id: item.id, editedAt: seen.state === 'edited' ? seen.editedAt : undefined, done: plan.done });
    },
  };
}
