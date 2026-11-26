import { useState } from 'react';
import { useAction } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import { undoPlan, type Action } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { browserTimeZone, readerTime } from '@/lib/format';
import { useWorkspace } from '@/lib/workspace';
import { canRun, useCapabilities } from './use-capabilities';

/** A look this recent is still good for the confirm. */
const lookFresh = 60_000;

/**
 * Undo, always confirmed. Reno looks at what Undo would change (still there, edited by someone since, already gone, out
 * of sight) as soon as you point at Undo, so the confirm usually opens knowing. Its button never waits on that look: the
 * server looks again before it changes anything and refuses what isn't safe, so pressing it early is safe too. When Undo
 * can't run, the button stays, disabled, with why (`capability`).
 */
export function useUndo(item: Action | undefined, workspaceId?: Id<'workspaces'>) {
  const { toast } = useWorkspace();
  const capabilities = useCapabilities();
  const check = useAction(api.inbox.undo.check);
  const run = useAction(api.inbox.undo.undo);
  // The item the confirm is for: the pane stays open while the item shown changes under it.
  const [confirming, setConfirming] = useState<string>();
  const [lookedAt, setLookedAt] = useState(0);
  const can = item ? capabilities.of(item, 'undo') : undefined;
  const found = item && undoPlan(item, readerTime());
  const plan = canRun(can) && found?.ok ? found : undefined;
  const look = useMutation({
    mutationFn: (id: string) => check({ workspaceId, actionId: id, timeZone: browserTimeZone() }),
    onSuccess: () => setLookedAt(Date.now()),
  });
  const undo = useMutation({
    mutationFn: ({ id, editedAt }: { id: string; editedAt?: number; done: string }) => run({ workspaceId, actionId: id, editedAt, timeZone: browserTimeZone() }),
    onSuccess: ({ note }, { done }) => { toast(note ?? done); setConfirming(undefined); },
  });
  const open = Boolean(item && confirming === item.id);
  const seen = open && look.variables === item?.id ? look.data : undefined;
  /** Look now, unless a recent look of this item is still good. */
  function lookAhead() {
    if (!item || !plan || undo.isPending) return;
    if (look.variables === item.id && (look.isPending || look.data && Date.now() - lookedAt < lookFresh)) return;
    look.mutate(item.id);
  }
  function close() {
    setConfirming(undefined);
    undo.reset();
  }
  const error = open && undo.error ? readableError(undo.error, 'Reno couldn’t undo this. Nothing was changed.') : undefined;
  return {
    capability: can,
    plan,
    fixHref: can?.fix && capabilities.fixHref(can.fix),
    open,
    /** What Reno found when it looked, for the confirm. */
    look: seen,
    looking: open && look.isPending && look.variables === item?.id,
    lookError: open && look.error && look.variables === item?.id ? readableError(look.error, 'Reno couldn’t look at it just now. Undo still checks before it changes anything.') : undefined,
    pending: undo.isPending && undo.variables?.id === item?.id,
    // The server's own look said the same as the confirm already does ("edited since"): said once.
    error: error && error !== seen?.note ? error : undefined,
    setOpen: (value: boolean) => { if (!value) close(); },
    /** Pointing at Undo: look ahead, so the confirm opens knowing. */
    prefetch: lookAhead,
    /** The button and the U key: confirm when Undo can run, or say why it can't. */
    ask() {
      if (!item) return;
      if (plan) {
        undo.reset();
        setConfirming(item.id);
        lookAhead();
      // Something to fix first (connect an app, add your Slack account): a small dialog says why, with the fix.
      } else if (can?.reason && (can.status === 'setup' || can.status === 'capture' || can.status === 'provider_limit')) setConfirming(item.id);
      else toast(can?.reason ?? 'There’s nothing for Reno to undo on this action.');
    },
    confirm() {
      if (!item || !plan || undo.isPending) return;
      // Already gone or out of sight: the confirm says so and has no button.
      if (seen && seen.state !== 'ready' && seen.state !== 'edited') return;
      // An edit someone made since: the confirm named it, so Undo deletes that version and no newer one. Without a look
      // yet, the server looks first and stops at an edit, which the confirm then shows.
      undo.mutate({ id: item.id, editedAt: seen?.state === 'edited' ? seen.editedAt : undefined, done: plan.done });
    },
  };
}
