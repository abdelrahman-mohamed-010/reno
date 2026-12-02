// What a workflow needs before it can be turned on. The editor shows these on the steps; the backend refuses to turn
// a workflow on while any remain. Drafts can be saved with them.
import type { IntegrationProvider } from '../providers';
import { ruleNeeds } from './conditions';
import { approvedFirst, reachable, triggerNode } from './graph';
import { messageProblem } from './message';
import { isSensitive, isTrigger, nodeSpecs, type EventSubject, type NodeRequirement } from './nodes';
import type { WorkflowDefinition, WorkflowNode } from './schema';
import { isTimeZone, maxWait, waitDuration } from './time';
import { webhookUrlProblem } from './webhook';

export type ReadinessContext = {
  /** Integrations connected in this workspace. */
  connected: ReadonlySet<IntegrationProvider>;
  /** Whether workflows can send email: through the workspace’s Email connection or the server’s sender. */
  email: boolean;
  /** The connected Slack workspace, to catch a destination from another one. */
  slackTeam?: string;
  /** Your own Slack account is added and working, so Reno can delete or edit what the agent sent as you. */
  slackAccount?: boolean;
};
export type WorkflowIssue = { nodeId?: string; field?: string; message: string };

const subjects: Record<EventSubject, string> = { item: 'a captured action', claim: 'a claim', session: 'a session' };

export function requirementMissing(requirement: NodeRequirement | undefined, context: ReadinessContext): string | undefined {
  switch (requirement) {
    case 'slack': return context.connected.has('slack') ? undefined : 'Connect Slack to use this.';
    case 'github': return context.connected.has('github') ? undefined : 'Connect GitHub to use this.';
    case 'sentry': return context.connected.has('sentry') ? undefined : 'Connect Sentry to use this.';
    case 'comment': return context.connected.has('github') || context.connected.has('linear') ? undefined
      : 'Connect GitHub or Linear to use this.';
    case 'undo': return context.connected.has('github') || context.connected.has('linear') || context.slackAccount ? undefined
      : 'Connect GitHub or Linear, or add your Slack account, to use this.';
    case 'email': return context.email ? undefined : 'Connect Email to use this.';
    default: return undefined;
  }
}

function nodeIssues(node: WorkflowNode, provides: EventSubject[], triggerType: WorkflowNode['type'] | undefined, context: ReadinessContext, approved: boolean): WorkflowIssue[] {
  const issues: WorkflowIssue[] = [];
  const add = (message: string, field?: string) => issues.push({ nodeId: node.id, field, message });
  const spec = nodeSpecs[node.type];
  const missing = requirementMissing(spec.requires, context);
  if (missing) add(missing);
  if (spec.needs && triggerType && !provides.includes(spec.needs)) add(`This step needs ${subjects[spec.needs]}, and this workflow’s trigger doesn’t have one.`);
  if (isSensitive(node.type) && triggerType && triggerType !== 'trigger.claim_false') {
    add('This step only runs on claims that didn’t match when sent. Start the workflow with “Claim didn’t match”.');
  }
  switch (node.type) {
    case 'trigger.claim_unsure':
      if (!node.settings.states.length) add('Choose at least one result.', 'states');
      break;
    case 'trigger.schedule':
      if (!isTimeZone(node.settings.timeZone)) add('Choose a valid time zone.', 'timeZone');
      break;
    case 'logic.if':
    case 'logic.filter': {
      const { rules } = node.settings.condition;
      if (!rules.length) add('Add at least one rule.', 'condition');
      if (rules.some((rule) => 'values' in rule && !rule.values.length)) add('Choose at least one value for each rule.', 'condition');
      const needed = rules.flatMap((rule) => ruleNeeds[rule.field] ?? []);
      if (triggerType && needed.some((need) => !provides.includes(need))) add('A rule checks something this workflow’s trigger doesn’t have.', 'condition');
      const slackTeams = rules.flatMap((rule) => rule.field === 'slack_channel' || rule.field === 'slack_mention' ? rule.values.map(({ team }) => team) : []);
      if (context.slackTeam && slackTeams.some((team) => team && team !== context.slackTeam)) {
        add('Slack was reconnected to another workspace. Choose the channels and people again.', 'condition');
      }
      break;
    }
    case 'logic.wait':
      if (waitDuration(node.settings) > maxWait) add('Wait at most 7 days.', 'amount');
      break;
    case 'logic.once':
      if (waitDuration(node.settings) > maxWait) add('Use at most 7 days.', 'amount');
      if (node.settings.per !== 'workflow' && triggerType && !provides.includes('item')) {
        add('This trigger has no captured action to compare. Choose “this workflow”.', 'per');
      }
      break;
    case 'act.email': {
      const problem = messageProblem(node.settings.note, provides);
      if (problem) add(problem, 'note');
      break;
    }
    case 'act.slack': {
      const problem = messageProblem(node.settings.note, provides);
      if (problem) add(problem, 'note');
      if (!node.settings.to) add('Choose where to send the message.', 'to');
      else if (context.slackTeam && node.settings.to.team && node.settings.to.team !== context.slackTeam) {
        add('Slack was reconnected to another workspace. Choose the destination again.', 'to');
      }
      break;
    }
    case 'act.webhook': {
      const urlIssue = webhookUrlProblem(node.settings.url);
      if (urlIssue) add(urlIssue, 'url');
      const problem = messageProblem(node.settings.note, provides);
      if (problem) add(problem, 'note');
      break;
    }
    case 'act.comment': {
      if ((node.settings.target === 'github' || node.settings.target === 'both') && !context.connected.has('github')) {
        add('Connect GitHub to comment on pull requests and issues.', 'target');
      }
      if ((node.settings.target === 'linear' || node.settings.target === 'both') && !context.connected.has('linear')) {
        add('Connect Linear to comment on Linear issues.', 'target');
      }
      if (!node.settings.includeSummary && !node.settings.note.trim()) {
        add('Write a comment, or include Reno’s summary.', 'note');
      } else {
        const problem = messageProblem(node.settings.note, provides);
        if (problem) add(problem, 'note');
      }
      break;
    }
    case 'act.github_request_review':
      if (!node.settings.reviewers.length && !node.settings.teamReviewers.length && !node.settings.useCodeowners) {
        add('Add at least one reviewer or team, or match CODEOWNERS.', 'reviewers');
      }
      break;
    case 'act.github_draft_pr': {
      const problem = messageProblem(node.settings.note, provides);
      if (problem) add(problem, 'note');
      break;
    }
    case 'act.undo':
      if (!node.settings.comments && !node.settings.pullRequests && !node.settings.issues && !node.settings.slackMessages) add('Choose what Reno may undo.', 'comments');
      if (node.settings.slackMessages && !context.slackAccount) add('Add your Slack account in Settings → Integrations → Slack so Reno can delete messages the agent sent as you.', 'slackMessages');
      if (!node.settings.optIn && !approved) add('Confirm that Reno may delete or close these on its own, or put “Ask me first” before this step.', 'optIn');
      break;
    case 'act.correction':
      if (!node.settings.optIn && !approved) add('Confirm that Reno may post corrections on its own, or put “Ask me first” before this step.', 'optIn');
      break;
  }
  return issues;
}

/** Everything that stops a workflow from being turned on, in the order the person should fix them. */
export function checkWorkflow(definition: WorkflowDefinition, context: ReadinessContext): WorkflowIssue[] {
  const trigger = triggerNode(definition);
  if (!trigger) return [{ message: 'Add a trigger. It decides when the workflow runs.' }];
  const issues: WorkflowIssue[] = [];
  const provides = nodeSpecs[trigger.type].provides ?? [];
  if (!definition.edges.some((edge) => edge.source === trigger.id)) issues.push({ nodeId: trigger.id, message: 'Add a step after the trigger.' });
  const connected = reachable(definition);
  for (const node of definition.nodes) {
    if (!isTrigger(node.type) && !connected.has(node.id)) issues.push({ nodeId: node.id, message: 'Connect this step to the workflow, or delete it.' });
    issues.push(...nodeIssues(node, provides, trigger.type, context, isSensitive(node.type) && approvedFirst(definition, node.id)));
  }
  return issues;
}
