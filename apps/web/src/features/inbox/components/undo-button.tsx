import { Confirm } from '@reno/ui';
import type { Action } from '@reno/core';
import type { Id } from '@/lib/convex';
import { useUndo } from '../hooks/use-undo';

/** Shown only when the connection can do it and it hasn't been undone. Always asks first. */
export function UndoButton({ item, workspaceId }: { item: Action; workspaceId?: Id<'workspaces'> }) {
  const { plan, pending, undo } = useUndo(item, workspaceId);
  if (!plan) return null;
  return <Confirm label={plan.label} description={plan.confirm} onConfirm={undo}>{pending ? 'Undoing…' : `Undo: ${plan.label.toLowerCase()}`}</Confirm>;
}

/**
 * The Undo line in the action details, shown only once something was undone. Everyday actions like a push
 * aren't labelled with what Reno can't do; the reason is given only if someone tries to undo one.
 */
export function useUndoStatus(item: Action, workspaceId?: Id<'workspaces'>) {
  return useUndo(item, workspaceId).undone;
}
