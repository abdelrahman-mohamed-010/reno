import { Callout, ConfirmDialog, IconButton } from '@reno/ui';
import { restoringKinds } from '@reno/core';
import type { useUndo } from '../hooks/use-undo';
import { CapabilityReason } from './capability-reason';

type Undo = ReturnType<typeof useUndo>;

/**
 * Undo's confirm. Its button works at once: Reno looks at the comment or message (usually before the confirm opens) and
 * the server looks again before changing anything. What the look found shows in place: still there, someone edited it
 * since (deleting removes that edit too), already gone, or out of sight. Only "still there" and "edited" can go ahead.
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
  const go = !look || look.state === 'ready' || look.state === 'edited';
  const stopped = !go;
  // Reopening or unresolving puts something back, so its confirm isn't red.
  const restores = restoringKinds.has(plan.kind);
  const still = plan.still ?? 'there';
  const quiet = looking ? `Checking it’s still ${still}…` : look?.state === 'ready' ? `Checked just now: it’s still ${still}.` : lookError;
  return <ConfirmDialog open onOpenChange={undo.setOpen} title={plan.label}
    description={stopped ? `Reno looked before changing anything, and ${restores ? 'left it as it is' : 'didn’t delete it'}.` : plan.confirm}
    confirm={go ? pending ? 'Undoing…' : plan.label : undefined} danger={!restores} busy={pending} onConfirm={undo.confirm}>
    {/* The look, in one quiet line that keeps its place: the button never waits on it. */}
    {go && look?.state !== 'edited' && <p role="status" className="min-h-[1lh] text-[length:var(--text-sm)] text-ink-3">{quiet}</p>}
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
    {/* Red only when Undo can run and removes something. Reopening or unresolving, off, or needing setup stays grey.
        Off uses aria-disabled, not disabled, so its tooltip still says why. */}
    {/* Pointing at it (or focusing it) looks ahead, so the confirm opens knowing what Undo would find. */}
    <IconButton icon="undo" label={undo.pending ? 'Undoing…' : label} keys={off ? undefined : 'u'}
      className={undo.plan && !restoringKinds.has(undo.plan.kind) ? 'undoTool' : undefined} aria-disabled={off || undo.pending || undefined}
      onPointerEnter={off ? undefined : undo.prefetch} onFocus={off ? undefined : undo.prefetch}
      onClick={off || undo.pending ? undefined : undo.ask}/>
    <UndoDialog undo={undo}/>
  </>;
}
