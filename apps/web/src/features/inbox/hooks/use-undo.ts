import { useState } from 'react';
import { useAction } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import { providerNames, undoPlan, type Action } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { timeOf } from '@/lib/format';
import { useWorkspace } from '@/lib/workspace';

export function useUndo(item: Action | undefined, workspaceId?: Id<'workspaces'>) {
  const { snapshot, toast } = useWorkspace();
  const run = useAction(api.inbox.undo.undo);
  const [confirming, setConfirming] = useState(false);
  const plan = item && undoPlan(item);
  // Slack messages were sent as you, so Undo needs your own Slack account, not only the Reno app.
  const connected = plan?.ok && snapshot.integrations.some(({ provider, connected, slackAccount }) =>
    provider === plan.provider && connected && (provider !== 'slack' || Boolean(slackAccount && !slackAccount.error)));
  const { mutate, isPending, variables } = useMutation({
    mutationFn: (actionId: string) => run({ workspaceId, actionId }),
    onSuccess: ({ note }) => toast(note ?? (plan?.ok ? plan.done : 'Undone')),
    onError: (error) => toast(readableError(error, 'Reno couldn’t undo this. Nothing was changed.')),
  });
  const ready = plan?.ok && connected && !item?.undone ? plan : undefined;
  return {
    plan: ready,
    undone: item?.undone && `Undone by you at ${timeOf(item.undone.at)}${item.undone.note ? `. ${item.undone.note}` : ''}`,
    // The pane stays open while you move on, so this is about this item only.
    pending: isPending && variables === item?.id,
    undo: () => { if (item) mutate(item.id); },
    confirming, setConfirming,
    /** The U shortcut: asks to confirm when Undo can run, or says why it can't. */
    ask() {
      if (ready) setConfirming(true);
      else if (item?.undone) toast('This action was already undone.');
      else if (!plan) toast('There’s nothing for Reno to undo on this action.');
      else if (!plan.ok) toast(plan.reason);
      else toast(plan.provider === 'slack' ? 'Add your own Slack account in Integrations to undo this.' : `Connect ${providerNames[plan.provider]} in Integrations to undo this.`);
    },
  };
}
