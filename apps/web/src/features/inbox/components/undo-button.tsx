import { Confirm } from '@reno/ui';
import type { useUndo } from '../hooks/use-undo';

/** Shown only when the connection can do it and it hasn't been undone. Always asks first, from a click or U. */
export function UndoButton({ undo }: { undo: ReturnType<typeof useUndo> }) {
  const { plan, pending, confirming, setConfirming } = undo;
  if (!plan) return null;
  return <Confirm label={plan.label} description={plan.confirm} onConfirm={undo.undo} keys="u" open={confirming} onOpenChange={setConfirming}>
    {pending ? 'Undoing…' : `Undo: ${plan.label.toLowerCase()}`}
  </Confirm>;
}

