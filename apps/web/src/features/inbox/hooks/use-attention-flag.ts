import { useMutation } from 'convex/react';
import { flagReasons, type Action } from '@reno/core';
import type { IconName } from '@reno/ui';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { useWorkspace } from '@/lib/workspace';

export type AttentionAction = { label: string; icon: IconName; run: () => void };

/**
 * The person's own way into Needs attention, for the item's menus. It shows only where it means something:
 * - "Add to Needs attention" on an item that isn't there (nothing needs a look, or it's reviewed);
 * - "Remove from Needs attention" when the person's own flag is the only reason it's there.
 * An item there for any other reason leaves the way it always did (review it, or snooze it); a snoozed one has Wake now.
 * Each change says what happened, with Undo.
 */
export function useAttentionFlag() {
  const { workspaceId, toast } = useWorkspace();
  const flag = useMutation(api.inbox.items.flag);
  const failed = (error: unknown) => toast(readableError(error));

  return (item: Action): AttentionAction | undefined => {
    const reasons = flagReasons(item);
    const { id } = item;
    if (!reasons.length) {
      const reviewed = Boolean(item.reviewed);
      return {
        label: 'Add to Needs attention', icon: 'flag',
        run: () => void flag({ workspaceId, id, flagged: true }).then(() => toast('Added to Needs attention.', {
          label: 'Undo', run: () => void flag({ workspaceId, id, flagged: false, reviewed }).catch(failed),
        }), failed),
      };
    }
    if (item.snoozed || reasons.some(({ by }) => by !== 'you')) return undefined;
    return {
      label: 'Remove from Needs attention', icon: 'x',
      run: () => void flag({ workspaceId, id, flagged: false }).then(() => toast('Removed from Needs attention.', {
        label: 'Undo', run: () => void flag({ workspaceId, id, flagged: true }).catch(failed),
      }), failed),
    };
  };
}
