import { Link } from 'react-router';
import { Button, Select, SettingRow, SettingsGroup, Switch } from '@reno/ui';
import type { Settings } from '@reno/core';
import type { Id } from '@/lib/convex';
import type { Toast } from '@/lib/feedback';
import { settingsRoutes, workspaceHref } from '@/lib/routing';
import { QuietHours } from './quiet-hours';
import { SlackRecipientPicker } from './slack-recipient-picker';
import { useSlackSettings } from '../hooks/use-slack-settings';

const activityOptions = [
  { value: 'off', label: 'Off' },
  { value: 'attention', label: 'Needs attention only' },
  { value: 'all', label: 'All recorded actions' },
];

export function SlackSettings({ workspaceId, settings, connected, toast }: {
  workspaceId?: Id<'workspaces'>; settings: Settings; connected: boolean; toast: Toast;
}) {
  const { open, trigger, recipient, destination, openPicker, closePicker, restoreFocus, toggleSummaries, changeActivity } =
    useSlackSettings({ workspaceId, settings, connected, toast });
  return <SettingsGroup title="Slack notifications">
    <SettingRow label="Activity alerts" description="Send Slack notifications for new activity in this workspace." className="flex-wrap">
      <Select label="Activity alerts" value={settings.activityNotifications ?? 'off'} options={activityOptions} onChange={changeActivity}/>
    </SettingRow>
    <SettingRow label="Session summaries" description="Send a Slack summary when a Claude Code session ends.">
      <Switch label="Session summaries" checked={settings.summaries} onChange={toggleSummaries}/>
    </SettingRow>
    <SettingRow label="Slack destination" description={recipient} className="flex-wrap">
      {connected ? <Button ref={trigger} onClick={openPicker}>{destination ? 'Change destination' : 'Choose destination'}</Button>
        : <Button asChild><Link to={workspaceHref(settingsRoutes.integrations, workspaceId)}>Connect Slack</Link></Button>}
    </SettingRow>
    <QuietHours key={[settings.quietStart, settings.quietEnd, settings.timeZone].join('-')} workspaceId={workspaceId} settings={settings} toast={toast}/>
    {connected && open && <SlackRecipientPicker workspaceId={workspaceId} destination={destination}
      onClose={closePicker} onCloseAutoFocus={restoreFocus} toast={toast}/>}
  </SettingsGroup>;
}
