import { useState } from 'react';
import { useMutation as useConvexMutation, useQuery } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import type { FunctionArgs } from 'convex/server';
import { useCommands, type Command } from '@/lib/commands';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { useWorkspace } from '@/lib/workspace';

/** The list's own query arguments, without paging: what "Delete reviewed" and "Delete all" cover. */
export type ListArgs = Omit<FunctionArgs<typeof api.inbox.items.list>, 'paginationOpts'>;
export type ListDeleteKind = 'reviewed' | 'all';

const actions = (count: number, more: boolean) => `${more ? 'at least ' : ''}${count.toLocaleString()} ${count === 1 && !more ? 'action' : 'actions'}`;

/**
 * "Delete reviewed" and "Delete all" in the list's menu: for good, and only what this list shows (its view and filters).
 * The confirm counts first, on the server, with the list's own rule, and says how many and how many aren't reviewed.
 * `where` names the list ("in All actions"), or "that match your filters".
 */
export function useListDelete(args: ListArgs, { where, empty }: { where: string; empty: boolean }) {
  const { toast } = useWorkspace();
  const [asking, setAsking] = useState<ListDeleteKind>();
  // Reviewed items can't be in a list of items to review: Needs attention, or reviewed "No".
  const reviewedPossible = !args.attention && args.review !== 'unreviewed';
  const counted = useQuery(api.inbox.cleanup.count, asking ? { ...args, reviewedOnly: asking === 'reviewed' } : 'skip');
  const run = useConvexMutation(api.inbox.cleanup.remove);
  const removing = useMutation({
    mutationFn: ({ kind }: { kind: ListDeleteKind; done: string }) => run({ ...args, reviewedOnly: kind === 'reviewed' }),
    onSuccess: (_, { done }) => { toast(done); setAsking(undefined); },
  });
  useCommands('inboxDelete', empty ? [] : [
    ...reviewedPossible ? [{ id: 'inbox.deleteReviewed', group: 'Inbox', label: 'Delete reviewed in this list…', icon: 'trash',
      keywords: ['clear', 'remove', 'read'], run: () => ask('reviewed') } satisfies Command] : [],
    { id: 'inbox.deleteAll', group: 'Inbox', label: 'Delete all in this list…', icon: 'trash', keywords: ['clear', 'remove'], run: () => ask('all') },
  ]);
  function ask(kind: ListDeleteKind) {
    removing.reset();
    setAsking(kind);
  }
  const counting = Boolean(asking) && counted === undefined;
  const nothing = counted?.count === 0;
  const reviewed = asking === 'reviewed';
  const description = !asking ? ''
    : counting ? 'Counting what this list holds…'
      : nothing ? `There are no ${reviewed ? 'reviewed ' : ''}actions ${where}.`
        : `Delete ${actions(counted!.count, counted!.more)}${reviewed ? ' you reviewed' : ''} ${where}? ${!reviewed && counted!.unreviewed
          ? `${counted!.unreviewed.toLocaleString()} of them ${counted!.unreviewed === 1 ? 'isn’t' : 'aren’t'} reviewed yet. ` : ''}Reno removes them for good, with their claims and notes. This can’t be undone.`;
  return {
    /** "Delete reviewed" is offered only where a reviewed item can be listed. */
    reviewedPossible,
    empty,
    open: Boolean(asking),
    title: reviewed ? 'Delete reviewed actions' : 'Delete all actions',
    description,
    /** The confirm's button: off while counting, gone when there's nothing to delete. */
    confirm: nothing ? undefined : reviewed ? 'Delete reviewed' : 'Delete all',
    busy: counting || removing.isPending,
    error: asking && removing.error ? readableError(removing.error, 'Reno couldn’t delete them. Nothing was deleted.') : undefined,
    ask,
    setOpen: (value: boolean) => { if (!value && !removing.isPending) setAsking(undefined); },
    confirmDelete() {
      if (!asking || !counted || nothing || removing.isPending) return;
      const many = actions(counted.count, counted.more);
      removing.mutate({ kind: asking, done: counted.more ? `Deleting ${many}…` : `Deleted ${many}` });
    },
  };
}
