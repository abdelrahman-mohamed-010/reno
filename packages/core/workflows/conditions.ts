// Deciding whether a trigger fires and whether an If or Filter matches, from facts about the event.
import { actionCaptureRule, type CaptureRule } from '../capture-rules';
import type { ClaimCheck, ClaimState } from '../claims';
import { attentionReason, slackMentions } from '../notifications';
import { slackConversation, slackLocalTimes } from '../slack';
import { failureStands } from '../write-checks';
import type { Action } from '../index';
import type { Condition, ConditionField, ConditionRule, EventSubject, WorkflowAgent, WorkflowApp } from './nodes';
import type { WorkflowEvent, WorkflowNode } from './schema';

/** What Reno knows about the event when a step runs. Missing facts never match a rule. */
export type WorkflowFacts = {
  app?: WorkflowApp; category?: CaptureRule; result?: 'ok' | 'error'; agent?: WorkflowAgent;
  /** A failed write that still stands: Reno is sure it failed, and the agent didn't do it again (write-checks.ts). */
  writeFailed?: boolean;
  /** The item's repository, and the ones its claim is about: a Slack message saying "acme/web#42 is merged" is about acme/web. */
  repositories?: string[];
  /** The branch a push went to. */
  branch?: string;
  /** Where a Slack message went: the conversation's ID when the capture has it, otherwise the channel name it was sent to. */
  slackChannel?: { id?: string; name?: string };
  slackDm?: boolean;
  /** People @mentioned in a Slack message. */
  mentions?: string[];
  /** Night where someone a Slack message was for is (slack.ts). Unknown until Reno has their time zones. */
  theirNight?: boolean;
  /** What the agent wrote: the message, comment, pull request or database statement. */
  text?: string;
  claimState?: ClaimState; failedChecks?: string[]; needsAttention?: boolean; reviewed?: boolean; quietHours: boolean;
};

type FactItem = Pick<Action, 'app' | 'type' | 'title' | 'destination' | 'result' | 'resultUnsure' | 'redoneBy' | 'agent' | 'refs' | 'content' | 'slackNames' | 'reviewed' |
  'sentryOutcome' | 'reviewRequested' | 'claimState' | 'claimAttention' | 'workflowFlag' | 'manualFlag' | 'secretTypes' | 'repeats'> & { at?: number };

export function workflowFacts({ item, claim, quiet }: {
  item?: FactItem;
  claim?: { state: ClaimState; checks: { name: string; state: ClaimCheck['state']; args?: { repo?: string } }[] };
  quiet: boolean;
}): WorkflowFacts {
  const repositories = [...new Set([item?.refs.repo, ...claim?.checks.map((check) => check.args?.repo) ?? []]
    .flatMap((repo) => repo ? [repo.toLowerCase()] : []))];
  const slack = item && slackPlace(item);
  const reached = item?.app === 'slack' && item.at !== undefined ? slackLocalTimes({ at: item.at, slackNames: item.slackNames }) : [];
  return {
    quietHours: quiet,
    ...repositories.length ? { repositories } : {},
    ...item && {
      app: item.app, category: actionCaptureRule(item), result: item.result, writeFailed: failureStands(item), agent: item.agent ?? 'claude',
      needsAttention: Boolean(attentionReason(item as Action)), reviewed: Boolean(item.reviewed),
      ...item.refs.branch && { branch: item.refs.branch.toLowerCase() },
      ...item.content !== undefined && { text: item.content },
    },
    ...slack && {
      ...(slack.id || slack.name) && { slackChannel: { id: slack.id, name: slack.name } },
      ...slack.dm !== undefined && { slackDm: slack.dm },
      ...item?.content !== undefined && { mentions: slackMentions(item.content) },
      ...reached.length ? { theirNight: reached.some(({ night }) => night) } : {},
    },
    ...claim && { claimState: claim.state, failedChecks: claim.checks.filter((check) => check.state === 'fails').map((check) => check.name) },
  };
}

const slackUser = /^[UW][A-Z0-9]{5,29}$/;
const channelName = (name: string) => name.replace(/^#/, '').toLowerCase();

/**
 * Where a Slack message went. The capture usually has the conversation's ID (Slack returns it); a failed or older
 * capture may only have the name the agent typed, and Reno fills in the name it looked up later. Whether it was a DM
 * is only said when one of these shows it.
 */
function slackPlace(item: FactItem): { id?: string; name?: string; dm?: boolean } | undefined {
  if (item.app !== 'slack') return undefined;
  const sent = [item.refs.channel, item.destination].filter((value): value is string => Boolean(value));
  const id = sent.find((value) => slackConversation.test(value));
  const typed = sent.find((value) => !slackConversation.test(value) && !slackUser.test(value) && /^#?[^\s#]{1,80}$/.test(value));
  const looked = item.slackNames?.channel;
  const name = looked?.startsWith('#') ? channelName(looked) : typed && channelName(typed);
  const dm = id?.startsWith('D') || (!id && sent.some((value) => slackUser.test(value))) || looked?.startsWith('DM with ') || name?.startsWith('mpdm-')
    ? true : id?.startsWith('C') || name ? false : undefined;
  return { id, name, dm };
}

/** What a rule needs the event to carry. */
export const ruleNeeds: Record<ConditionField, EventSubject | undefined> = {
  app: 'item', category: 'item', result: 'item', agent: 'item', repository: 'item', organization: 'item', branch: 'item', slack_channel: 'item',
  slack_mention: 'item', slack_dm: 'item', their_night: 'item', text: 'item', needs_attention: 'item', reviewed: 'item',
  claim_state: 'claim', failed_check: 'claim', quiet_hours: undefined,
};

type ListRule = Extract<ConditionRule, { values: unknown }>;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A branch pattern, where * stands for any text. */
const branchMatches = (pattern: string, branch: string) =>
  new RegExp(`^${pattern.toLowerCase().split('*').map(escaped).join('.*')}$`).test(branch);
/** A whole word or phrase, ignoring capitals and spacing: "refund" matches "Refund!" but not "refunded". */
const containsPhrase = (text: string, phrase: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}_])${phrase.trim().split(/\s+/).map(escaped).join('\\s+')}(?![\\p{L}\\p{N}_])`, 'iu').test(text);

/** Whether the event has one of the rule's values, or undefined when Reno can't tell. */
function ruleHit(rule: ListRule, facts: WorkflowFacts): boolean | undefined {
  const anyOf = (actual: (string | undefined)[]) => {
    const wanted = new Set((rule.values as string[]).map((value) => value.toLowerCase()));
    return actual.every((value) => value === undefined) ? undefined : actual.some((value) => value !== undefined && wanted.has(value.toLowerCase()));
  };
  switch (rule.field) {
    case 'app': return anyOf([facts.app]);
    case 'category': return anyOf([facts.category]);
    case 'result': return anyOf([facts.result]);
    case 'agent': return anyOf([facts.agent]);
    case 'repository': return anyOf(facts.repositories ?? [undefined]);
    case 'organization': return anyOf(facts.repositories?.map((repository) => repository.split('/')[0]) ?? [undefined]);
    case 'claim_state': return anyOf([facts.claimState]);
    case 'failed_check': return anyOf(facts.failedChecks ?? [undefined]);
    case 'branch': {
      const { branch } = facts;
      return branch === undefined ? undefined : rule.values.some((pattern) => branchMatches(pattern, branch));
    }
    case 'slack_channel': {
      const place = facts.slackChannel;
      // A conversation ID is exact; the name is the fallback for a capture without one. A DM is in no channel.
      if (place?.id) return rule.values.some(({ id }) => id === place.id);
      if (place?.name) return rule.values.some(({ name }) => channelName(name) === place.name);
      return facts.slackDm ? false : undefined;
    }
    case 'slack_mention': {
      const { mentions } = facts;
      return mentions === undefined ? undefined : rule.values.some(({ id }) => mentions.includes(id));
    }
    case 'text': {
      const { text } = facts;
      return text === undefined ? undefined : rule.values.some((phrase) => containsPhrase(text, phrase));
    }
  }
}

export function ruleMatches(rule: ConditionRule, facts: WorkflowFacts): boolean {
  if (!('values' in rule)) {
    const value = rule.field === 'quiet_hours' ? facts.quietHours : rule.field === 'reviewed' ? facts.reviewed
      : rule.field === 'slack_dm' ? facts.slackDm : rule.field === 'their_night' ? facts.theirNight : facts.needsAttention;
    if (value === undefined) return false;
    return rule.op === 'is' ? value : !value;
  }
  const hit = ruleHit(rule, facts);
  // Without the fact, Reno can't tell, so the rule doesn't match either way.
  if (hit === undefined) return rule.field === 'failed_check' && rule.op === 'is_not' && facts.claimState !== undefined;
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
      return event.type === 'action' && facts.result === 'error' && facts.writeFailed !== false && inList(trigger.settings.apps, facts.app);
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
