import { useState } from 'react';
import { useAction } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import { repeatNoun, repeatStands, undoPlan, type Action } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { browserTimeZone, readerTime } from '@/lib/format';
import { useWorkspace } from '@/lib/workspace';
import { canRun, useCapabilities } from './use-capabilities';

/**
 * Deleting the extra copies of a message the agent posted again and again (packages/core/repeats.ts), keeping the first.
 * Always confirmed. Each copy is an Undo of its own on the server, looked at first; the toast says what was left and why.
 * Offered only when Undo could delete this kind of message here (`can`): the copies are the same kind as the first.
 */
export function useRepeats(item: Action | undefined, workspaceId?: Id<'workspaces'>) {
  const { toast } = useWorkspace();
  const capabilities = useCapabilities();
  const run = useAction(api.inbox.undo.undoRepeats);
  const [confirming, setConfirming] = useState<string>();
  const loop = item && repeatStands(item) ? item.repeats : undefined;
  const can = item && loop ? capabilities.of(item, 'undo') : undefined;
  const plan = item && loop ? undoPlan(item, readerTime()) : undefined;
  const extra = loop ? loop.count - 1 : 0;
  const noun = item ? repeatNoun(item) : 'message';
  const remove = useMutation({
    mutationFn: (id: string) => run({ workspaceId, actionId: id, timeZone: browserTimeZone() }),
    onSuccess: ({ deleted, left, reason }) => {
      const done = deleted === 0 ? 'No copies were deleted.' : deleted === 1 ? `Deleted 1 extra ${noun}.` : `Deleted ${deleted} extra copies.`;
      if (!deleted && !left) {
        toast('The extra copies were already gone.');
        setConfirming(undefined);
        return;
      }
      toast(left ? `${done} ${left === 1 ? '1 is' : `${left} are`} left${reason ? `: ${reason}` : '. Press Delete again for the rest.'}` : done);
      setConfirming(undefined);
    },
  });
  const open = Boolean(item && confirming === item.id);
  return {
    /** How many extra copies there are, when the item is the first copy of a loop that still needs a look. */
    extra,
    noun,
    /** Undo can delete this kind of message here; otherwise the toolbar's Undo says why. */
    ready: Boolean(loop && canRun(can) && plan?.ok),
    open,
    pending: remove.isPending && remove.variables === item?.id,
    error: open && remove.error ? readableError(remove.error, 'Reno couldn’t delete the copies. Nothing was changed.') : undefined,
    ask() {
      if (!item || !loop) return;
      remove.reset();
      setConfirming(item.id);
    },
    setOpen(value: boolean) {
      if (value) return;
      setConfirming(undefined);
      remove.reset();
    },
    confirm() {
      if (item && !remove.isPending) remove.mutate(item.id);
    },
  };
}
