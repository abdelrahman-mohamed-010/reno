import { Button, Form, SettingRow, Switch, TimeSelect } from '@reno/ui';
import type { Settings } from '@reno/core';
import type { Id } from '@/lib/convex';
import type { Toast } from '@/lib/feedback';
import { useQuietHours } from '../hooks/use-quiet-hours';

export function QuietHours({ workspaceId, settings, toast }: { workspaceId?: Id<'workspaces'>; settings: Settings; toast: Toast }) {
  const { enabled, hours, schedule, pending, sameTime, valid, setStart, setEnd, submit, toggle } = useQuietHours({ workspaceId, settings, toast });
  return <>
    <SettingRow label="Quiet hours" description={schedule ?? 'Off. Slack notifications can arrive at any time.'}>
      <Switch label="Quiet hours" checked={enabled} disabled={pending} onChange={toggle}/>
    </SettingRow>
    {enabled && <div>
      <Form layout="settings" onSubmit={submit}>
        <TimeSelect label="Start" value={hours.quietStart} disabled={pending} onChange={setStart}/>
        <TimeSelect label="End" value={hours.quietEnd} disabled={pending} onChange={setEnd}/>
        <Button type="submit" disabled={pending || !valid}>Save quiet hours</Button>
      </Form>
      {sameTime && <p className="px-(--space-8) pb-(--space-5) text-sm text-ink-3">Choose different start and end times.</p>}
    </div>}
  </>;
}
