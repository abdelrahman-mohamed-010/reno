import { useState, type FormEvent } from 'react';
import { useMutation as useConvexMutation } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import type { Settings } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError, type Toast } from '@/lib/feedback';

export function useQuietHours({ workspaceId, settings, toast }: { workspaceId?: Id<'workspaces'>; settings: Settings; toast: Toast }) {
  const update = useConvexMutation(api.workspace.updateSettings);
  const [hours, setHours] = useState(() => ({ quietStart: settings.quietStart || '22:00', quietEnd: settings.quietEnd || '08:00' }));
  const timeZone = settings.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const sameTime = hours.quietStart === hours.quietEnd;
  const save = useMutation({
    mutationFn: (value: typeof hours) => update({ workspaceId, value: { ...value, timeZone } }),
    onSuccess: (_, value) => toast(value.quietStart ? 'Quiet hours saved' : 'Quiet hours cleared'),
    onError: (error) => toast(readableError(error)),
  });
  return {
    hours, timeZone, pending: save.isPending, sameTime,
    setStart: (quietStart: string) => setHours((previous) => ({ ...previous, quietStart })),
    setEnd: (quietEnd: string) => setHours((previous) => ({ ...previous, quietEnd })),
    submit: (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!sameTime && !save.isPending) save.mutate(hours);
    },
    clear: () => { if (!save.isPending) save.mutate({ quietStart: '', quietEnd: '' }); },
  };
}
