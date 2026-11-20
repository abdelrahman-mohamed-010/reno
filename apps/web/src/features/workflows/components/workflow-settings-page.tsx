import { Button, DataList, PageHeader, SettingRow, SettingsGroup, Switch } from '@reno/ui';
import { graphLimits } from '@reno/core';
import { SlackTargetField } from '../nodes/fields';
import { useWorkflowSettings } from '../hooks/use-workflow-settings';
import { QuietHours } from './quiet-hours';

/** Settings for every workflow in this workspace. */
export function WorkflowSettingsPage() {
  const page = useWorkflowSettings();
  return <>
    <PageHeader title="Workflow settings" description="Settings for every workflow in this workspace."/>
    <div className="grid gap-(--space-8)">
      <SettingsGroup title="Running" description="Stop everything at once, without turning each workflow off.">
        <SettingRow label="Pause all workflows" description={page.paused
          ? 'Paused: no workflow starts. Runs already going finish, and changes in their cancel window still wait for you.'
          : 'Workflows start when their trigger happens.'}>
          <Switch label="Pause all workflows" checked={page.paused} disabled={page.busy} onChange={page.setPaused}/>
        </SettingRow>
        <SettingRow label="Let workflows undo and post corrections" description={page.changesOn
          ? 'Steps that delete, close or post a correction can run, after their cancel window and your opt-in or approval.'
          : 'Off: those steps skip in every workflow, and the run history says so.'}>
          <Switch label="Let workflows undo and post corrections" checked={page.changesOn} disabled={page.busy} onChange={page.setChanges}/>
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup title="Default Slack destination" description="Templates and new Slack steps send here until you choose otherwise in the step.">
        <div className="grid gap-(--space-3) p-(--space-8)">
          <SlackTargetField value={page.slack} context={page.context} onChange={(target) => page.setSlack(target)}/>
          {page.slack && <Button size="sm" variant="ghost" className="justify-self-start" disabled={page.busy} onClick={() => page.setSlack(null)}>Clear</Button>}
        </div>
      </SettingsGroup>

      <SettingsGroup title="Quiet hours" description="Slack messages and emails wait until quiet hours end, unless a step says to send right away.">
        <QuietHours workspaceId={page.workspaceId} settings={page.settings} toast={page.toast}/>
      </SettingsGroup>

      <SettingsGroup title="Limits" description="Fixed, to keep workflows safe and quiet.">
        <div className="p-(--space-8)">
          <DataList items={[
            { label: 'Runs per workflow', value: 'Up to 100 an hour. Runs past that are skipped and listed.' },
            { label: 'Undo and corrections', value: 'Up to 5 an hour in this workspace.' },
            { label: 'Longest wait', value: '7 days, the time Reno keeps activity.' },
            { label: 'Steps per workflow', value: `Up to ${graphLimits.nodes}.` },
            { label: 'Run history', value: 'Kept for 8 days.' },
          ]}/>
        </div>
      </SettingsGroup>
    </div>
  </>;
}
