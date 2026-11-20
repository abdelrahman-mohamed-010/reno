import { useState } from 'react';
import { useMutation } from 'convex/react';
import type { SlackTarget } from '@reno/core';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { useWorkspace } from '@/lib/workspace';
import type { FormContext } from '../nodes/types';

type Change = { workflowsPaused?: boolean; workflowChangesOff?: boolean; workflowSlack?: SlackTarget | null };

/** Automation settings: pause every workflow, turn Undo and corrections off, the default Slack destination, quiet hours. */
export function useWorkflowSettings() {
  const { workspaceId, snapshot, toast } = useWorkspace();
  const update = useMutation(api.workspaces.settings.updateWorkflows);
  const [busy, setBusy] = useState(false);
  const { settings } = snapshot;
  // What the Slack destination field needs: which integrations are connected here.
  const context: FormContext = {
    workspaceId, connected: new Set(snapshot.integrations.filter((integration) => integration.connected).map((integration) => integration.provider)),
    timeZone: settings.timeZone ?? 'UTC', issues: {},
  };
  async function save(value: Change, done: string) {
    setBusy(true);
    try { await update({ workspaceId, value }); toast(done); }
    catch (error) { toast(readableError(error)); }
    finally { setBusy(false); }
  }
  return {
    workspaceId, settings, toast, busy, context,
    paused: Boolean(settings.workflowsPaused), changesOn: !settings.workflowChangesOff, slack: (settings.workflowSlack ?? null) as SlackTarget | null,
    setPaused: (workflowsPaused: boolean) => void save({ workflowsPaused }, workflowsPaused ? 'Workflows paused. None will start until you resume them.' : 'Workflows resumed.'),
    setChanges: (on: boolean) => void save({ workflowChangesOff: !on }, on ? 'Workflows can undo and post corrections again.' : 'Undo and corrections are off in every workflow.'),
    setSlack: (workflowSlack: SlackTarget | null) => void save({ workflowSlack }, workflowSlack ? `New Slack steps and templates send to ${workflowSlack.name}.` : 'Default Slack destination cleared.'),
  };
}
