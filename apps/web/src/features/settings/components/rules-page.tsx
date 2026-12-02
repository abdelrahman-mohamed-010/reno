import { Button, Field, Form, Input, PageHeader, Select, SettingRow, SettingsGroup } from '@reno/ui';
import { captureMode, captureGroups } from '@reno/core';
import type { WorkspacePageProps } from '@/lib/workspace';
import { useCaptureRules } from '../hooks/use-capture-rules';
import { ClaimRules } from './claim-rules';
import { RedactionRules } from './redaction-rules';

const overrideModes = [{ value: 'show', label: 'Include' }, { value: 'hide', label: 'Exclude' }];
const captureModes = [
  { value: 'skip', label: 'Skip' },
  { value: 'record', label: 'Record' },
  { value: 'attention', label: 'Record + needs attention' },
];

export function RulesPage(scope: WorkspacePageProps) {
  const { settings, mode, setMode, changeRule, addOverride, removeOverride } = useCaptureRules(scope);
  return <>
    <PageHeader title="Capture and claims" description={`Choose what Reno records in ${scope.workspaceName}, which claims it checks, and what should appear in Needs attention. Changes apply to new activity.`}/>
    <div className="settingsBlocks">
      <ClaimRules {...scope}/>
      {captureGroups.map((group) => <SettingsGroup key={group.name} title={group.name}>
        {group.rules.map(([id, label]) => <SettingRow key={id} label={label} className="flex-wrap">
          <Select label={label} value={captureMode(settings, id)} options={captureModes} onChange={(mode) => changeRule(id, mode)}/>
        </SettingRow>)}
      </SettingsGroup>)}
      <SettingsGroup title="Tool overrides" description="Include additional tools or exclude tools by name. Included tools follow their capture category.">
        {settings.overrides.map(({ pattern, mode }) => <SettingRow key={pattern} label={pattern} description={mode === 'show' ? 'Include' : 'Exclude'}>
          <Button size="sm" onClick={() => removeOverride(pattern)}>Remove</Button>
        </SettingRow>)}
        <Form layout="settings" onSubmit={addOverride}>
          <Field label="Tool name pattern" required><Input name="pattern" maxLength={100} placeholder="mcp__slack"/></Field>
          <Select label="Override mode" value={mode} onChange={setMode} options={overrideModes}/>
          <Button type="submit">Add rule</Button>
        </Form>
      </SettingsGroup>
      <RedactionRules {...scope}/>
    </div>
  </>;
}
