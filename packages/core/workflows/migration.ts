// Notification settings from before workflows, turned into workflows that send exactly what they used to.
import type { Settings } from '../index';
import { defaultNodeSettings, type SlackTarget } from './nodes';
import type { WorkflowDefinition, WorkflowNode } from './schema';

export type MigratedWorkflow = { name: string; template?: string; definition: WorkflowDefinition };

/** Where the old settings sent Slack notifications: a channel wins over a DM, as before. */
export function legacySlackTarget(settings: Settings, team?: string): SlackTarget | undefined {
  if (settings.slackChannel) return { kind: 'channel', id: settings.slackChannel.id, name: `#${settings.slackChannel.name}`, team };
  if (settings.slackUser) return { kind: 'dm', id: settings.slackUser, name: settings.slackRecipientName ?? 'Your Slack DM', team };
}

function line(nodes: WorkflowNode[]): WorkflowDefinition {
  const placed = nodes.map((node, index) => ({ ...node, id: `n${index + 1}`, position: { x: 80 + index * 260, y: 200 } }));
  return {
    version: 1, nodes: placed,
    edges: placed.slice(1).map((node, index) => ({ id: `e${index + 1}`, source: placed[index].id, sourceHandle: 'main', target: node.id })),
  };
}
const node = <N extends WorkflowNode>(value: Omit<N, 'id' | 'position'>) => ({ id: '', position: { x: 0, y: 0 }, ...value }) as N;

/**
 * Before workflows, a workspace could send activity alerts (all actions, or only those needing attention), claim
 * alerts as replies in the item's thread (sent even during quiet hours unless turned off), Sentry alerts and session
 * summaries, all to one Slack destination. Nothing was sent without a destination, so nothing is created then.
 */
export function notificationWorkflows(settings: Settings, team?: string): MigratedWorkflow[] {
  const to = legacySlackTarget(settings, team);
  if (!to) return [];
  const slack = (quietHours: 'wait' | 'send') => node({ type: 'act.slack', settings: { ...defaultNodeSettings('act.slack'), to, inThread: true, quietHours } });
  const workflows: MigratedWorkflow[] = [];
  const activity = settings.activityNotifications;
  if (activity === 'all' || activity === 'attention') {
    const trigger = node({ type: 'trigger.action', settings: defaultNodeSettings('trigger.action') });
    const attention = node({ type: 'logic.filter', name: 'Needs attention', settings: { condition: { match: 'all', rules: [{ field: 'needs_attention', op: 'is' }] } } });
    workflows.push({
      name: activity === 'all' ? 'Slack alert for every action' : 'Slack alert when an action needs attention',
      definition: line(activity === 'all' ? [trigger, slack('wait')] : [trigger, attention, slack('wait')]),
    });
    workflows.push({
      name: 'Slack alert when a claim isn’t true', template: 'claim-thread',
      definition: line([
        node({ type: 'trigger.claim_false', settings: { alsoWhenItBreaks: true } }),
        slack(settings.urgentDuringQuiet === false ? 'wait' : 'send'),
      ]),
    });
    workflows.push({
      name: 'Slack alert when a Sentry error comes back',
      definition: line([node({ type: 'trigger.sentry_returned', settings: {} }), slack('wait')]),
    });
  }
  if (settings.summaries) {
    workflows.push({
      name: 'Session summary', template: 'session-summary',
      definition: line([node({ type: 'trigger.session_ended', settings: {} }), slack('wait')]),
    });
  }
  return workflows;
}

/** The settings once their notifications live in workflows: the old path is off. */
export function withoutLegacyNotifications(settings: Settings): Settings {
  return {
    ...settings, activityNotifications: undefined, summaries: false, urgentDuringQuiet: undefined,
    slackUser: '', slackRecipientName: undefined, slackChannel: undefined, workflowsMigrated: true,
  };
}
