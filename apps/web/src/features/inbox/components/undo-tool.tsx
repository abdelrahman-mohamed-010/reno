import { Callout, ConfirmDialog, IconButton } from '@reno/ui';
import type { useUndo } from '../hooks/use-undo';
import { CapabilityReason } from './capability-reason';

type Undo = ReturnType<typeof useUndo>;

/**
 * Undo's confirm. It opens while Reno looks at the comment or message first, and says what it found: someone edited it
 * since (deleting removes that edit too), it's already gone, or Reno can't see it. Only "ready" and "edited" can go ahead.
 * When Undo can't run here yet, the same dialog says why, with the fix.
 */
function UndoDialog({ undo }: { undo: Undo }) {
  const { plan, look, looking, lookError, error, pending, capability } = undo;
  if (!undo.open) return null;
  if (!plan) {
    return capability?.reason ? <ConfirmDialog open onOpenChange={undo.setOpen} title="Undo isn’t available here"
      description="Reno can’t undo this action yet." onConfirm={() => undo.setOpen(false)}>
      <p><CapabilityReason can={capability} fixHref={undo.fixHref}/></p>
    </ConfirmDialog> : null;
  }
  const go = look?.state === 'ready' || look?.state === 'edited';
  const stopped = look && !go;
  return <ConfirmDialog open onOpenChange={undo.setOpen} title={plan.label}
    description={stopped ? 'Reno looked before changing anything, and didn’t delete it.' : plan.confirm}
    confirm={looking || go ? pending ? 'Undoing…' : plan.label : undefined} danger busy={looking || pending} onConfirm={undo.confirm}>
    {looking && <span role="status" className="text-ink-3">Looking at it first…</span>}
    {lookError && <Callout tone="bad" size="sm" role="alert">{lookError}</Callout>}
    {look?.state === 'edited' && <Callout tone="warn" size="sm" role="status">{look.note}</Callout>}
    {stopped && <Callout tone={look.state === 'gone' ? 'info' : 'warn'} size="sm" role="status">
      {look.note ?? (look.state === 'gone' ? 'It was already deleted.' : 'Reno can’t tell what Undo would change, so it changed nothing.')}
    </Callout>}
    {error && <Callout tone="bad" size="sm" role="alert">{error}</Callout>}
  </ConfirmDialog>;
}

/**
 * Undo in the item's toolbar, beside Open, Snooze and Note. Named for what it does ("Undo: delete comment") and asks
 * first. When something must be set up first, it opens a dialog that says what. Already undone, or nothing Reno can undo
 * (a push, a database change): it stays in its place, off, and its tooltip says why.
 */
export function UndoTool({ undo }: { undo: Undo }) {
  const can = undo.capability;
  const off = !can || can.status === 'done' || can.status === 'none';
  const label = undo.plan ? `Undo: ${undo.plan.label.toLowerCase()}` : !can ? 'Undo'
    : can.status === 'done' ? can.reason ?? 'Already undone'
      : can.status === 'none' ? can.reason ?? 'Nothing to undo' : `Undo: ${can.reason ?? 'not available here'}`;
  return <>
    {/* Red only when Undo can run: red means "this removes something". Off or needing setup stays grey. Off uses
        aria-disabled, not disabled, so its tooltip still says why. */}
    <IconButton icon="undo" label={undo.pending ? 'Undoing…' : label} keys={off ? undefined : 'u'}
      className={undo.plan ? 'undoTool' : undefined} aria-disabled={off || undo.pending || undefined}
      onClick={off || undo.pending ? undefined : undo.ask}/>
    <UndoDialog undo={undo}/>
  </>;
}
