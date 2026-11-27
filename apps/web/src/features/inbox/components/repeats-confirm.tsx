import { Callout, ConfirmDialog } from '@reno/ui';
import type { useRepeats } from '../hooks/use-repeats';

/** Deleting a loop's extra copies, confirmed: how many, that the first stays, and that Reno looks at each one first. */
export function RepeatsConfirm({ repeats }: { repeats: ReturnType<typeof useRepeats> }) {
  if (!repeats.open) return null;
  const { extra, noun, pending } = repeats;
  const label = extra === 1 ? `Delete 1 extra ${noun}` : `Delete ${extra} extra copies`;
  return <ConfirmDialog open onOpenChange={repeats.setOpen} title={`${label}?`}
    description={`The first ${noun} stays. Reno looks at each copy before deleting it, and leaves one alone if someone edited it since.`}
    confirm={pending ? 'Deleting…' : label} danger busy={pending} onConfirm={repeats.confirm}>
    {repeats.error && <Callout tone="bad" size="sm" role="alert">{repeats.error}</Callout>}
  </ConfirmDialog>;
}
