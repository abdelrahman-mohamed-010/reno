import { Select, SettingRow, SettingsGroup, Switch } from '@reno/ui';
import type { WorkspacePageProps } from '@/lib/workspace';
import { useClaimRules } from '../hooks/use-claim-rules';

const reviewModes = [
  { value: 'record', label: 'Only when a claim is wrong' },
  { value: 'attention', label: 'Every message with claims' },
];

export function ClaimRules(scope: WorkspacePageProps) {
  const rules = useClaimRules(scope);
  const on = rules.enabled && rules.available;
  return <SettingsGroup title="Claims"
    description="Reno reads the messages the agent sends for you (Slack messages, Linear and GitHub comments, Linear issues and pull request descriptions) and checks what they claim against your connected tools. Message text is sent to Google Gemini to find the claims; the checks themselves use only your integrations.">
    <SettingRow label="Check claims in messages the agent sends" description={rules.available
      ? 'Off by default. Applies to new messages. Anything Reno can’t check is shown as such, never as passing.'
      : 'Unavailable: this Reno server has no AI key configured.'}>
      <Switch label="Check claims in messages the agent sends" checked={on} disabled={!rules.available} onChange={rules.setEnabled}/>
    </SettingRow>
    <SettingRow label="Needs attention" description="When a message should appear in Needs attention." className="flex-wrap">
      {on ? <Select label="Needs attention" value={rules.mode === 'skip' ? 'record' : rules.mode} options={reviewModes} onChange={rules.setMode}/>
        : <span className="text-ink-3">Off</span>}
    </SettingRow>
    <SettingRow label="Urgent alerts during quiet hours" description="Send the Slack alert right away when a claim isn’t true, even in quiet hours.">
      <Switch label="Urgent alerts during quiet hours" checked={rules.urgent && on} disabled={!on} onChange={rules.setUrgent}/>
    </SettingRow>
  </SettingsGroup>;
}
