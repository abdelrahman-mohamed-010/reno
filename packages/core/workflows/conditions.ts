// Deciding whether a trigger fires and whether an If or Filter matches, from facts about the event.
import { actionCaptureRule, type CaptureRule } from '../capture-rules';
import type { ClaimCheck, ClaimState } from '../claims';
import { attentionReason } from '../notifications';
import type { Action } from '../index';
import type { Condition, ConditionField, ConditionRule, EventSubject, WorkflowAgent, WorkflowApp } from './nodes';
import type { WorkflowEvent, WorkflowNode } from './schema';

/** What Reno knows about the event when a step runs. Missing facts never match a rule. */
export type WorkflowFacts = {
  app?: WorkflowApp; category?: CaptureRule; result?: 'ok' | 'error'; agent?: WorkflowAgent;
  /** The item's repository, and the ones its claim is about: a Slack message saying "acme/web#42 is merged" is about acme/web. */
  repositories?: string[];
  claimState?: ClaimState; failedChecks?: string[]; needsAttention?: boolean; reviewed?: boolean; quietHours: boolean;
};

export function workflowFacts({ item, claim, quiet }: {
  item?: Pick<Action, 'app' | 'type' | 'title' | 'destination' | 'result' | 'agent' | 'refs' | 'reviewed' | 'sentryOutcome' | 'reviewRequested' | 'claimState' | 'claimAttention' | 'workflowFlag'>;
  claim?: { state: ClaimState; checks: { name: string; state: ClaimCheck['state']; args?: { repo?: string } }[] };
  quiet: boolean;
}): WorkflowFacts {
  const repositories = [...new Set([item?.refs.repo, ...claim?.checks.map((check) => check.args?.repo) ?? []]
    .flatMap((repo) => repo ? [repo.toLowerCase()] : []))];
  return {
    quietHours: quiet,
    ...repositories.length ? { repositories } : {},
    ...item && {
      app: item.app, category: actionCaptureRule(item), result: item.result, agent: item.agent ?? 'claude',
      needsAttention: Boolean(attentionReason(item as Action)), reviewed: Boolean(item.reviewed),
    },
    ...claim && { claimState: claim.state, failedChecks: claim.checks.filter((check) => check.state === 'fails').map((check) => check.name) },
  };
}

/** What a rule needs the event to carry. */
export const ruleNeeds: Record<ConditionField, EventSubject | undefined> = {
  app: 'item', category: 'item', result: 'item', agent: 'item', repository: 'item', needs_attention: 'item', reviewed: 'item',
  claim_state: 'claim', failed_check: 'claim', quiet_hours: undefined,
};

function listValue(rule: Extract<ConditionRule, { values: unknown }>, facts: WorkflowFacts): (string | undefined)[] {
  switch (rule.field) {
    case 'app': return [facts.app];
    case 'category': return [facts.category];
    case 'result': return [facts.result];
    case 'agent': return [facts.agent];
    case 'repository': return facts.repositories ?? [undefined];
    case 'claim_state': return [facts.claimState];
    case 'failed_check': return facts.failedChecks ?? [undefined];
  }
}

export function ruleMatches(rule: ConditionRule, facts: WorkflowFacts): boolean {
  if (!('values' in rule)) {
    const value = rule.field === 'quiet_hours' ? facts.quietHours : rule.field === 'reviewed' ? facts.reviewed : facts.needsAttention;
    if (value === undefined) return false;
    return rule.op === 'is' ? value : !value;
  }
  const actual = listValue(rule, facts);
  // Without the fact, Reno can't tell, so the rule doesn't match either way.
  if (actual.every((value) => value === undefined)) return rule.field === 'failed_check' && rule.op === 'is_not' && facts.claimState !== undefined;
  const wanted = new Set(rule.values.map((value) => value.toLowerCase()));
  const hit = actual.some((value) => value !== undefined && wanted.has(value.toLowerCase()));
  return rule.op === 'is' ? hit : !hit;
}

/** An empty condition matches everything. */
export function evaluateCondition(condition: Condition, facts: WorkflowFacts) {
  if (!condition.rules.length) return true;
  return condition.match === 'all'
    ? condition.rules.every((rule) => ruleMatches(rule, facts))
    : condition.rules.some((rule) => ruleMatches(rule, facts));
}

/** Whether a workflow's trigger fires for an event. */
export function triggerMatches(trigger: WorkflowNode, event: WorkflowEvent, facts: WorkflowFacts): boolean {
  const inList = <T extends string>(list: T[], value?: T) => !list.length || (value !== undefined && list.includes(value));
  switch (trigger.type) {
    case 'trigger.action':
      return event.type === 'action' && inList(trigger.settings.apps, facts.app) &&
        inList(trigger.settings.categories, facts.category) && inList(trigger.settings.agents, facts.agent);
    case 'trigger.write_failed':
      return event.type === 'action' && facts.result === 'error' && inList(trigger.settings.apps, facts.app);
    case 'trigger.claim_false':
      return event.type === 'claim' && (event.state === 'false' || (trigger.settings.alsoWhenItBreaks && event.state === 'broke_later'));
    case 'trigger.claim_broke':
      return event.type === 'claim' && event.state === 'broke_later';
    case 'trigger.claim_unsure':
      return event.type === 'claim' && (event.state === 'partly' || event.state === 'cant_tell') && trigger.settings.states.includes(event.state);
    case 'trigger.sentry_returned': return event.type === 'sentry';
    case 'trigger.session_ended': return event.type === 'session';
    case 'trigger.schedule': return event.type === 'schedule';
    default: return false;
  }
}
