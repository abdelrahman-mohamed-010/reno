import type { ActionData, Settings } from './index';

export const captureGroups = [
  { name: 'GitHub', rules: [
    ['github_comment', 'GitHub comment'],
    ['github_pr_open', 'Pull request opened'],
    ['github_pr_merge', 'Pull request merged'],
    ['github_pr_close', 'Pull request closed'],
    ['github_push', 'Branch pushed'],
    ['github_force_push', 'Branch force-pushed'],
    ['github_branch_delete', 'Remote branch deleted'],
    ['github_other', 'Other GitHub writes'],
  ] },
  { name: 'Slack', rules: [
    ['slack_message', 'Slack message sent'],
    ['slack_other', 'Other Slack writes'],
  ] },
  { name: 'Linear', rules: [
    ['linear_issue_create', 'Linear issue created'],
    ['linear_issue_update', 'Linear issue updated'],
    ['linear_other', 'Other Linear writes'],
  ] },
  { name: 'Vercel', rules: [
    ['vercel_production', 'Deployed to production'],
    ['vercel_deploy', 'Preview deployment'],
    ['vercel_other', 'Other Vercel writes'],
  ] },
  { name: 'Sentry', rules: [['sentry_issue_resolve', 'Sentry issue resolved']] },
  { name: 'Databases', rules: [
    ['database_change', 'Database changed'],
    ['database_production', 'Production database changed'],
    ['database_destructive', 'Data deleted or dropped'],
  ] },
  // Rare, and each one can cost money or take production down (operations.ts).
  { name: 'Money and production', rules: [
    ['payment_change', 'Payment or subscription changed'],
    ['dns_change', 'DNS record changed'],
    ['infra_destructive', 'Infrastructure deleted'],
    ['infra_change', 'Infrastructure changed'],
    ['package_publish', 'Package published'],
  ] },
  { name: 'Other tools', rules: [
    ['other_action', 'Other captured writes'],
  ] },
] as const;

export type CaptureRule = typeof captureGroups[number]['rules'][number][0];
export type CaptureMode = 'skip' | 'record' | 'attention';
export type CaptureRules = Partial<Record<CaptureRule, boolean | CaptureMode>>;

export function isCaptureRule(key: string): key is CaptureRule {
  return captureGroups.some(({ rules }) => rules.some(([rule]) => rule === key));
}

export function captureEnabled(settings: Settings, rule: CaptureRule) {
  return captureMode(settings, rule) !== 'skip';
}

// Changes that can't be undone, or that reach production, are put in front of the person unless they choose otherwise.
// Terraform applies and Kubernetes changes are recorded quietly: agents run them as part of the work.
const defaultModes: Partial<Record<CaptureRule, CaptureMode>> = {
  database_destructive: 'attention', database_production: 'attention', vercel_production: 'attention',
  payment_change: 'attention', dns_change: 'attention', infra_destructive: 'attention', package_publish: 'attention',
};

export function captureMode(settings: Settings, rule: CaptureRule): CaptureMode {
  const value = settings.captureRules?.[rule] ?? defaultModes[rule];
  if (value === false || value === 'skip') return 'skip';
  return value === 'attention' ? 'attention' : 'record';
}
/** Slack writes people read as messages: sent, edited, scheduled, or a file shared with its caption. Not drafts. */
export const slackMessageTypes: ReadonlySet<string> = new Set(['message', 'message_edit', 'message_scheduled', 'file_share']);

export function actionCaptureRule({ app, type }: ActionData): CaptureRule {
  switch (app) {
    case 'github':
      if (/(?:^|_)comments?(?:_|$)/.test(type)) return 'github_comment';
      if (type === 'pr_open' || /^(?:create|open)_(?:pull_request|pr)$/.test(type)) return 'github_pr_open';
      if (type === 'pr_merge') return 'github_pr_merge';
      if (type === 'pr_close' || /^(?:close)_(?:pull_request|pr)$/.test(type)) return 'github_pr_close';
      if (type === 'push' || type === 'push_files') return 'github_push';
      if (type === 'force_push') return 'github_force_push';
      if (type === 'branch_delete' || type === 'delete_branch') return 'github_branch_delete';
      return 'github_other';
    case 'slack': return slackMessageTypes.has(type) ? 'slack_message' : 'slack_other';
    case 'linear': return type === 'issue_create' ? 'linear_issue_create' : type === 'issue_update' ? 'linear_issue_update' : 'linear_other';
    case 'vercel': return type === 'production_deploy' ? 'vercel_production' : type === 'deploy' ? 'vercel_deploy' : 'vercel_other';
    case 'sentry': return 'sentry_issue_resolve';
    case 'database': return type === 'destructive_change' ? 'database_destructive' : type === 'production_change' ? 'database_production' : 'database_change';
    case 'operations':
      return type === 'payment' ? 'payment_change' : type === 'dns_change' ? 'dns_change' : type === 'release' ? 'package_publish'
        : type === 'infra_destructive' ? 'infra_destructive' : 'infra_change';
    case 'other': return 'other_action';
  }
}

const ruleLabels = new Map<string, string>(captureGroups.flatMap(({ rules }) => rules.map(([key, label]): [string, string] => [key, label])));
/** A capture rule as people read it, such as "Branch force-pushed". */
export const captureRuleLabel = (rule: CaptureRule) => ruleLabels.get(rule) ?? rule;
