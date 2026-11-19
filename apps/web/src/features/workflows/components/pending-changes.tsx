import { Button, Callout } from '@reno/ui';
import type { Id } from '@/lib/convex';
import { untilOf } from '@/lib/format';
import { usePendingChanges, type WaitingEntry } from '../hooks/use-runs';

/** What one waiting entry is, in a line: "Delete comment: … · in 8 min", or the question. */
export const waitingTitle = (entry: WaitingEntry) => entry.kind === 'approval' ? entry.label : `${entry.label}, ${untilOf(entry.until)}`;

/** What happens next, from the person's side. */
export const waitingText = (entry: WaitingEntry, workflowName: string) => entry.kind === 'approval'
  ? `“${workflowName}” is waiting for your answer. Without one ${untilOf(entry.until)}, it takes “No answer”.`
  : entry.state === 'running' ? 'Reno is doing this now, so it can’t be canceled.' : `“${workflowName}” will do this unless you cancel. The rest of the run goes on.`;

/** Approve and Decline for a question; Cancel for a change in its cancel window. */
export function WaitingButtons({ entry, busy, onCancel, onAnswer }: {
  entry: WaitingEntry; busy: boolean; onCancel: () => void; onAnswer: (approve: boolean) => void;
}) {
  if (entry.kind === 'approval') {
    return <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="primary" disabled={busy} onClick={() => onAnswer(true)}>Approve</Button>
      <Button size="sm" disabled={busy} onClick={() => onAnswer(false)}>Decline</Button>
    </div>;
  }
  return <Button size="sm" disabled={busy || entry.state === 'running'} onClick={onCancel}>{entry.state === 'running' ? 'Happening now' : 'Cancel'}</Button>;
}

/** On an item's card: what workflows are about to do to it, or are asking you about it. */
export function PendingChanges({ actionId, workspaceId }: { actionId: string; workspaceId?: Id<'workspaces'> }) {
  const { pending, busy, cancel, answer } = usePendingChanges(actionId, workspaceId);
  return pending.flatMap((run) => run.waiting.map((entry) => <Callout key={`${run.id}:${entry.nodeId}`} tone="warn" className="mt-(--space-7)"
    title={waitingTitle(entry)}>
    <div className="grid justify-items-start gap-2">
      <span>{waitingText(entry, run.workflowName)}</span>
      <WaitingButtons entry={entry} busy={busy} onCancel={() => cancel(run.id, entry.nodeId)} onAnswer={(approve) => answer(run.id, entry.nodeId, approve)}/>
    </div>
  </Callout>));
}
