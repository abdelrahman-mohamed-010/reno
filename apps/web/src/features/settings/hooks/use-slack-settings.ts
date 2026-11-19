import { useRef, useState } from 'react';
import { useMutation } from 'convex/react';
import { slackDestination, type Settings } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError, type Toast } from '@/lib/feedback';

export function useSlackSettings({ workspaceId, settings, connected, toast }: {
  workspaceId?: Id<'workspaces'>; settings: Settings; connected: boolean; toast: Toast;
}) {
  const update = useMutation(api.workspaces.settings.update);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const destination = slackDestination(settings);
  const recipient = connected
    ? settings.slackChannel ? `#${settings.slackChannel.name}`
      : settings.slackUser ? `DM to ${settings.slackRecipientName ?? 'your selected Slack member'}`
        : 'Choose a Slack DM or channel for this workspace.'
    : 'Connect Slack to choose where notifications go.';
  return { open, trigger, recipient, destination,
    openPicker: () => setOpen(true), closePicker: () => setOpen(false), restoreFocus: () => trigger.current?.focus(),
    toggleSummaries: (summaries: boolean) => void update({ workspaceId, value: { summaries } }).catch((error) => toast(readableError(error))),
    changeActivity: (activityNotifications: string) => {
      if (activityNotifications === 'off' || activityNotifications === 'attention' || activityNotifications === 'all') {
        void update({ workspaceId, value: { activityNotifications } }).catch((error) => toast(readableError(error)));
      }
    },
  };
}
