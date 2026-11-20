import { useState, type FormEvent } from 'react';
import { useMutation as useConvexMutation } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import { quietHoursActive, type Settings } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError, type Toast } from '@/lib/feedback';

type QuietHoursUpdate = Partial<Pick<Settings, 'quietStart' | 'quietEnd' | 'quietHoursEnabled' | 'timeZone'>>;
const suggestedHours = { quietStart: '22:00', quietEnd: '08:00' };

export function useQuietHours({ workspaceId, settings, toast }: { workspaceId?: Id<'workspaces'>; settings: Settings; toast: Toast }) {
  const update = useConvexMutation(api.workspaces.settings.update);
  const savedHours = { quietStart: settings.quietStart, quietEnd: settings.quietEnd };
  const hasSchedule = quietHoursActive(savedHours);
  const enabled = quietHoursActive(settings);
  const [hours, setHours] = useState(() => hasSchedule ? savedHours : suggestedHours);
  const timeZone = settings.timeZone ?? (hasSchedule ? 'UTC' : Intl.DateTimeFormat().resolvedOptions().timeZone);
  const sameTime = Boolean(hours.quietStart && hours.quietStart === hours.quietEnd);
  const valid = quietHoursActive(hours);
  const save = useMutation({
    mutationFn: (value: QuietHoursUpdate) => update({ workspaceId, value }),
    onSuccess: (_, value) => {
      if (value.quietHoursEnabled === false) {
        setHours(hasSchedule ? savedHours : suggestedHours);
        toast('Quiet hours turned off');
      } else toast('Quiet hours saved');
    },
    onError: (error) => toast(readableError(error)),
  });
  return {
    enabled, hours, pending: save.isPending, sameTime, valid,
    schedule: enabled ? `${savedHours.quietStart}–${savedHours.quietEnd} · ${timeZone.replaceAll('_', ' ')}` : undefined,
    setStart: (quietStart: string) => setHours((previous) => ({ ...previous, quietStart })),
    setEnd: (quietEnd: string) => setHours((previous) => ({ ...previous, quietEnd })),
    submit: (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (enabled && valid && !save.isPending) save.mutate({ ...hours, timeZone });
    },
    toggle: (checked: boolean) => {
      if (save.isPending) return;
      save.mutate(checked ? { ...(hasSchedule ? savedHours : suggestedHours), timeZone, quietHoursEnabled: true }
        : { quietHoursEnabled: false });
    },
  };
}
