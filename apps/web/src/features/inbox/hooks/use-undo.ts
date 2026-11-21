import { useAction } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import { undoPlan, type Action } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { timeOf } from '@/lib/format';
import { useWorkspace } from '@/lib/workspace';

export function useUndo(item: Action, workspaceId?: Id<'workspaces'>) {
  const { snapshot, toast } = useWorkspace();
  const run = useAction(api.inbox.undo.undo);
  const plan = undoPlan(item);
  // Slack messages were sent as you, so Undo needs your own Slack account, not only the Reno app.
  const connected = plan?.ok && snapshot.integrations.some(({ provider, connected, slackAccount }) =>
    provider === plan.provider && connected && (provider !== 'slack' || Boolean(slackAccount && !slackAccount.error)));
  const { mutate, isPending } = useMutation({
    mutationFn: () => run({ workspaceId, actionId: item.id }),
    onSuccess: ({ note }) => toast(note ?? (plan?.ok ? plan.done : 'Undone')),
    onError: (error) => toast(readableError(error, 'Reno couldn’t undo this. Nothing was changed.')),
  });
  return {
    plan: plan?.ok && connected && !item.undone ? plan : undefined,
    undone: item.undone && `Undone by you at ${timeOf(item.undone.at)}${item.undone.note ? `. ${item.undone.note}` : ''}`,
    pending: isPending,
    undo: () => mutate(),
  };
}
