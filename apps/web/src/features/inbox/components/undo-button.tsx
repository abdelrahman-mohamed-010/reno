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

/** One honest line about undo for the Captured action details. */
export function useUndoStatus(item: Action, workspaceId?: Id<'workspaces'>) {
  const { undone, reason } = useUndo(item, workspaceId);
  return undone ?? reason;
}
