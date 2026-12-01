import {
  Avatar, Button, Confirm, Field, Form, FormActions, FormError, Icon, Input, PanelPage, Segmented, Select, SettingRow, SettingsGroup, SettingsPanel, shortcutText, Switch,
} from '@reno/ui';
import type { Preferences } from '@reno/core';
import type { ThemeChoice } from '../hooks/use-appearance';
import { useAccountSettings } from '../hooks/use-account-settings';

const sections = [
  { value: 'profile', label: 'Profile', icon: 'user' },
  { value: 'preferences', label: 'Preferences', icon: 'filters' },
  { value: 'notifications', label: 'Notifications', icon: 'bell' },
  { value: 'shortcuts', label: 'Shortcuts', icon: 'keyboard' },
] as const;
const themes: { value: ThemeChoice; label: string }[] = [{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }, { value: 'system', label: 'System' }];

/** The person's own settings, in one large panel from the account menu. Workspace settings stay in the sidebar. */
export function AccountPanel() {
  const account = useAccountSettings();
  const { preferences, options, set, alerts } = account;
  const choice = <K extends keyof typeof options>(key: K, label: string) =>
    <Select label={label} value={String(preferences[key])} options={options[key]} onChange={(value) => set(key)(value as Preferences[K])}/>;

  return <SettingsPanel open={account.open} onOpenChange={(open) => { if (!open) account.close(); }} onCloseAutoFocus={account.returnFocus} title="Account settings"
    sections={[...sections]} section={account.section} onSection={account.setSection}
    header={<><Avatar name={account.who.name} appearance="account" decorative fallback={<Icon name="user" size={14}/>}/>
      <div><strong>{account.who.name}</strong><span>{account.who.email}</span></div></>}
    menuFooter={<Button variant="ghost" className="w-full justify-start" onClick={account.signOut}><Icon name="logout" size={15}/>Sign out</Button>}>

    <PanelPage value="profile" title="Profile" description="Your account in every workspace.">
      <SettingsGroup>
        <Form className="p-(--space-8)" onSubmit={account.profile.save}>
          <Field label="Name" required><Input value={account.profile.name} maxLength={60} autoComplete="name"
            onChange={(event) => account.profile.setName(event.target.value)}/></Field>
          <Field label="Email"><Input value={account.who.email} readOnly/></Field>
          <FormError>{account.profile.error}</FormError>
          <FormActions align="start"><Button variant="primary" type="submit" disabled={!account.profile.changed || account.profile.saving}>
            {account.profile.saving ? 'Saving…' : 'Save name'}
          </Button><span role="status" className="text-ink-3">{account.profile.saved && 'Name saved'}</span></FormActions>
        </Form>
      </SettingsGroup>
      <SettingsGroup title="Delete your data" danger>
        <SettingRow label="Delete my data" description="Removes your activity, preferences and integrations in every workspace, and unlinks your machines.">
          <Confirm label="Delete my data" onConfirm={account.deleteData}
            description="This permanently deletes data from every workspace on your account and revokes all device links."/>
        </SettingRow>
      </SettingsGroup>
    </PanelPage>

    <PanelPage value="preferences" title="Preferences" description="How Reno looks and behaves for you, in every workspace.">
      <SettingsGroup title="Dates and times">
        <SettingRow label="Time" description="Every time in Reno, such as 14:05 or 2:05 PM.">{choice('timeFormat', 'Time')}</SettingRow>
        <SettingRow label="Date" description="Day headings, filters and history.">{choice('dateFormat', 'Date')}</SettingRow>
        <SettingRow label="Week starts on" description="The calendars in date filters.">{choice('weekStart', 'Week starts on')}</SettingRow>
      </SettingsGroup>
      <SettingsGroup title="Inbox">
        <SettingRow label="Open Reno on" description="The page you land on when you open Reno.">{choice('startPage', 'Open Reno on')}</SettingRow>
        <SettingRow label="After marking reviewed" description="With E or the Mark reviewed button.">{choice('afterReview', 'After marking reviewed')}</SettingRow>
        <SettingRow label="Group the list by" description="You can also switch it from the icon beside the filters.">{choice('groupBy', 'Group the list by')}</SettingRow>
        <SettingRow label="Rows" description="Compact rows hide the preview, so more fit on screen.">{choice('density', 'Rows')}</SettingRow>
      </SettingsGroup>
      <SettingsGroup title="Appearance" description="Saved in this browser.">
        <SettingRow label="Theme" description="System follows your computer’s light or dark setting.">
          <Segmented label="Theme" value={account.theme} options={themes} onChange={account.chooseTheme}/>
        </SettingRow>
      </SettingsGroup>
    </PanelPage>

    <PanelPage value="notifications" title="Notifications" description="Alerts Reno shows you directly. Slack and email alerts are workflows.">
      <SettingsGroup title="Browser" description="Saved in this browser, and active only while Reno is open in a tab.">
        <SettingRow label="Notify me when something needs attention" description={!alerts.supported ? 'This browser can’t show notifications.'
          : alerts.permission === 'denied' ? 'Your browser blocks notifications from Reno. Allow them in this site’s settings (the icon left of the address), then turn this on.'
            : alerts.on ? 'On: when a new action lands in Needs attention and Reno’s tab isn’t in front, a notification shows it. Click it to open the item.'
              : 'Off. Turning it on asks your browser for permission.'}>
          <Switch label="Notify me when something needs attention" checked={alerts.on} disabled={!alerts.supported || alerts.permission === 'denied'}
            onChange={(next) => void alerts.toggle(next)}/>
        </SettingRow>
        {alerts.on && <SettingRow label="Test notification" description="Shows one now, so you can see what they look like.">
          <Button size="sm" onClick={alerts.test}><Icon name="bell" size={14}/>Send a test</Button>
        </SettingRow>}
        <SettingRow label="Play a sound when something needs attention" description={!alerts.sound.supported ? 'This browser can’t play alert sounds.'
          : alerts.sound.on ? 'On: plays a subtle chime when a new action lands in Needs attention while you’re in another window — even if OS banners are muted.'
            : 'Off. Works independently of browser notifications, with no permission prompt.'}>
          <Switch label="Play a sound when something needs attention" checked={alerts.sound.on} disabled={!alerts.sound.supported}
            onChange={alerts.sound.toggle}/>
        </SettingRow>
        {alerts.sound.on && <SettingRow label="Test sound" description="Plays the chime once at its normal volume.">
          <Button size="sm" onClick={() => void alerts.sound.test()}><Icon name="volume" size={14}/>Play test sound</Button>
        </SettingRow>}
      </SettingsGroup>
    </PanelPage>

    <PanelPage value="shortcuts" title="Shortcuts" description={`${shortcutText('mod+k')} opens search and commands from anywhere.`}>
      <SettingsGroup>
        <SettingRow label="One-key shortcuts" description={preferences.shortcuts
          ? 'On: J and K move, E reviews, X selects, N adds a note, and more.'
          : `Off: letters do nothing on their own. ${shortcutText('mod+k')}, ? and Esc still work.`}>
          <Switch label="One-key shortcuts" checked={preferences.shortcuts} onChange={set('shortcuts')}/>
        </SettingRow>
        <SettingRow label="All shortcuts" description="Every key that works on the page you’re on. Press ? anywhere to see it.">
          <Button size="sm" onClick={account.showShortcuts}><Icon name="keyboard" size={14}/>Show shortcuts</Button>
        </SettingRow>
      </SettingsGroup>
    </PanelPage>
  </SettingsPanel>;
}
