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
  // The item the confirmation is for: the pane stays open while the item shown changes under it.
  const [confirming, setConfirming] = useState<string>();
  const plan = item && undoPlan(item);
  // Slack messages were sent as you, so Undo needs your own Slack account, not only the Reno app.
  const connected = plan?.ok && snapshot.integrations.some(({ provider, connected, slackAccount }) =>
    provider === plan.provider && connected && (provider !== 'slack' || Boolean(slackAccount && !slackAccount.error)));
  const { mutate, isPending, variables } = useMutation({
    mutationFn: ({ id }: { id: string; done: string }) => run({ workspaceId, actionId: id }),
    onSuccess: ({ note }, { done }) => toast(note ?? done),
    onError: (error) => toast(readableError(error, 'Reno couldn’t undo this. Nothing was changed.')),
  });
  const ready = plan?.ok && connected && !item?.undone ? plan : undefined;
  return {
    plan: ready,
    undone: item?.undone && `Undone by you at ${timeOf(item.undone.at)}${item.undone.note ? `. ${item.undone.note}` : ''}`,
    pending: isPending && variables?.id === item?.id,
    undo: () => { if (item && ready) mutate({ id: item.id, done: ready.done }); },
    confirming: Boolean(item && confirming === item.id),
    setConfirming: (open: boolean) => setConfirming(open ? item?.id : undefined),
    /** The U shortcut: asks to confirm when Undo can run, or says why it can't. */
    ask() {
      if (ready) setConfirming(item?.id);
      else if (item?.undone) toast('This action was already undone.');
      else if (!plan) toast('There’s nothing for Reno to undo on this action.');
      else if (!plan.ok) toast(plan.reason);
      else toast(plan.provider === 'slack' ? 'Add your own Slack account in Integrations to undo this.' : `Connect ${providerNames[plan.provider]} in Integrations to undo this.`);
    },
  };
}
