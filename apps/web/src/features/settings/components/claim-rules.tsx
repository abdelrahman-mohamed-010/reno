import { Select, SettingRow, SettingsGroup, Switch } from '@reno/ui';
import type { WorkspacePageProps } from '@/lib/workspace';
import { useClaimRules } from '../hooks/use-claim-rules';

const claimModes = [
  { value: 'skip', label: 'Don’t check' },
  { value: 'record', label: 'Check, flag if wrong' },
  { value: 'attention', label: 'Check, always review' },
];

export function ClaimRules(scope: WorkspacePageProps) {
  const rules = useClaimRules(scope);
  const off = !rules.enabled || !rules.available;
  return <SettingsGroup title="Claims"
    description="Reno reads what the agent writes to people (Slack, Linear, GitHub comments, pull request descriptions) and its final message to you, then checks each claim against your connected tools. Message text is sent to Google Gemini to find the claims; the checks themselves use only your integrations.">
    <SettingRow label="AI claim checks" description={rules.available ? 'Off by default. Claims that can’t be checked are shown as such, never as passing.'
      : 'Unavailable: this Reno server has no AI key configured.'}>
      <Switch label="AI claim checks" checked={rules.enabled && rules.available} disabled={!rules.available} onChange={rules.setEnabled}/>
    </SettingRow>
    <SettingRow label="Claims to other people" description="Slack messages, comments and pull request descriptions." className="flex-wrap">
      {off ? <span className="text-ink-3">Off</span>
        : <Select label="Claims to other people" value={rules.mode('others')} options={claimModes} onChange={(mode) => rules.setMode('others', mode)}/>}
    </SettingRow>
    <SettingRow label="Claims to you" description="The agent’s final message in each turn. Only messages with claims appear in the inbox." className="flex-wrap">
      {off ? <span className="text-ink-3">Off</span>
        : <Select label="Claims to you" value={rules.mode('you')} options={claimModes} onChange={(mode) => rules.setMode('you', mode)}/>}
    </SettingRow>
    <SettingRow label="Urgent alerts during quiet hours" description="Send a Slack alert right away when a claim to other people isn’t true, even in quiet hours.">
      <Switch label="Urgent alerts during quiet hours" checked={rules.urgent && !off} disabled={off} onChange={rules.setUrgent}/>
    </SettingRow>
  </SettingsGroup>;
}
