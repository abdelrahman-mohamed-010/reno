import { Button, Form, TimeSelect } from '@reno/ui';
import type { Settings } from '@reno/core';
import type { Id } from '@/lib/convex';
import type { Toast } from '@/lib/feedback';
import { useQuietHours } from '../hooks/use-quiet-hours';

export function QuietHours({ workspaceId, settings, toast }: { workspaceId?: Id<'workspaces'>; settings: Settings; toast: Toast }) {
  const { hours, timeZone, pending, sameTime, setStart, setEnd, submit, clear } = useQuietHours({ workspaceId, settings, toast });
  return <div className="px-(--space-5) py-(--space-4)">
    <h3 className="font-semibold">Quiet hours</h3>
    <p className="mb-2 text-sm text-ink-3">Slack notifications wait until quiet hours end. Times use {timeZone.replaceAll('_', ' ')}.</p>
    <Form layout="inline" onSubmit={submit}>
      <TimeSelect label="Start" value={hours.quietStart} onChange={setStart}/>
      <TimeSelect label="End" value={hours.quietEnd} onChange={setEnd}/>
      <Button type="submit" disabled={pending || sameTime}>Save quiet hours</Button>
      {settings.quietStart && settings.quietEnd && <Button variant="ghost" disabled={pending} onClick={clear}>Clear quiet hours</Button>}
    </Form>
    {sameTime && <p className="mt-1 text-sm text-ink-3">Choose different start and end times.</p>}
  </div>;
}
