// Always say why: whether Undo, Edit, Post correction or Load can run on an item, and when it can't, why, in plain
// words, with the fix. One rule for the item pane, the U key, menus, the claims section and workflow checks
// (docs/engine-plan.md, step 8). It builds on undoPlan, editableComment and the claim rules instead of restating them.
import type { Action, Integration, LiveState } from './index';
import {
  claimAlarm, claimResolution, claimSource, clockTime, resolvedText,
  type ClaimCheck, type ClaimResolution, type ClaimState, type ReaderTime,
} from './claims';
import { commentLocation, commentOperation, editableComment, githubCommentLocation, linearReviewComment } from './comments';
import { providerNames } from './providers';
import { slackMessageTarget, slackWriteScope, type SlackAccount, type SlackHistoryScope } from './slack';
import { closedOnGithub, undoPlan, type UndoKind } from './undo';

/** Undo, Edit, Post correction, or Load (the comment's text or link, from GitHub or Linear). */
export type CapabilityVerb = 'undo' | 'edit' | 'correct' | 'load';

/**
 * - `ready`: it can be done now.
 * - `probably`: it looks possible, but only the provider can tell, when it runs: what a GitHub App installation or a
 *   personal token may do in a repository, or which Slack conversations Reno's app was added to. Show the action; the
 *   action itself still checks. `reason` says what's unknown.
 * - `setup`: an integration, account, scope or setting is missing. `fix` links to where to add it.
 * - `capture`: Reno didn't record what it needs to be sure (which comment, which message). Do it there instead; `open`
 *   links to it when Reno has the address.
 * - `provider_limit`: the provider doesn't let apps do it.
 * - `done`: nothing left to do: undone, already deleted (by the agent, Reno or someone), the claim resolved, or the
 *   correction posted. `reason` says what happened, and when.
 * - `none`: there's nothing to do for this kind of item. Pushes, merges, branch deletes and database changes are `none`
 *   for Undo, like failed actions: the UI shows nothing, to avoid clutter, and `reason` keeps the plain words for a
 *   tooltip ("Pushes, merges and branch deletes can't be safely undone with one click. Revert them in Git or on GitHub.").
 */
export type CapabilityStatus = 'ready' | 'probably' | 'setup' | 'capture' | 'provider_limit' | 'done' | 'none';
export type CapabilityFix = { label: string; href: 'integrations' | 'devices' | 'claims' };
export type Capability = {
  status: CapabilityStatus;
  reason?: string;
  /** Where to fix a `setup` gap (or a connection's problem): Integrations, Devices, or the claim check settings. */
  fix?: CapabilityFix;
  /** The item at the provider, to do it there (`capture`, `provider_limit`), or the correction that was posted. */
  open?: { label: string; url: string };
};

/** A Reno GitHub App installation: the account it's on, and whether it covers all of that account's repositories. */
export type AppInstallation = { account: string; selection: 'all' | 'selected' };

/**
 * What the workspace has set up, as `capability` needs it. A provider that is missing isn't connected. `error`: the
 * problem the daily check found. Build it from the workspace snapshot with `capabilitySetup`.
 */
export type CapabilitySetup = {
  /** `app`: connected through the Reno GitHub App, with its installations; without it, a personal token. */
  github?: { error?: string; app?: AppInstallation[] };
  linear?: { error?: string };
  sentry?: { error?: string };
  /** Reno's Slack app (the bot), and the person's own Slack account (a user token) when they added it. */
  slack?: { error?: string; account?: Pick<SlackAccount, 'scopes' | 'error' | 'correctionsAsYou'> };
  /** Claim checks: `on` in the workspace's settings, and `ai`: the server has an AI set up to read claims. */
  claims?: { on: boolean; ai: boolean };
};

type SnapshotIntegration = Pick<Integration, 'provider' | 'connected' | 'error' | 'githubApp' | 'slackAccount'>;

/**
 * The setup from the workspace snapshot: `snapshot.integrations`, and for claims `snapshot.settings.claimChecks` and
 * whether the server's AI reads claims (`api.system.config.config`'s `claimChecks`).
 */
export function capabilitySetup(integrations: readonly SnapshotIntegration[], claims?: { on: boolean; ai: boolean }): CapabilitySetup {
  const row = (provider: SnapshotIntegration['provider']) => integrations.find((entry) => entry.provider === provider && entry.connected);
  const [github, linear, sentry, slack] = (['github', 'linear', 'sentry', 'slack'] as const).map(row);
  const account = slack?.slackAccount;
  return {
    ...(github && { github: { error: github.error, app: github.githubApp?.installations.map(({ account, selection }) => ({ account, selection })) } }),
    ...(linear && { linear: { error: linear.error } }),
    ...(sentry && { sentry: { error: sentry.error } }),
    ...(slack && { slack: { error: slack.error, account: account && { scopes: account.scopes, error: account.error, correctionsAsYou: account.correctionsAsYou } } }),
    ...(claims && { claims }),
  };
}

export type CapabilityItem = Pick<Action,
  'app' | 'type' | 'result' | 'refs' | 'destination' | 'live' | 'undone' | 'content' | 'claimState' | 'claimCount' | 'claimResolved' | 'claimNote'>;

/**
 * One statement, as the claims section shows it (`ClaimView`): its state and checks, its resolution, the correction that
 * was posted, and the correction's text (`correction`; without it, Reno has none to offer).
 */
export type CapabilityClaim = {
  state: ClaimState;
  checks?: readonly Pick<ClaimCheck, 'name' | 'args' | 'state' | 'later'>[];
  resolved?: ClaimResolution;
  posted?: { at: number; url?: string };
  correction?: string;
};

/** `time`: how the reader sees times, for reasons that name one. `claim`: the statement, for `correct`. */
export type CapabilityOptions = { time?: ReaderTime; claim?: CapabilityClaim };

/**
 * Whether `verb` can run on `item` now and, when it can't, why and what fixes it. Pure: it reads only the item, the
 * workspace's setup and the claim, and never the provider, so `ready` and `probably` don't promise success. The action
 * still looks before it acts.
 */
export function capability(item: CapabilityItem, verb: CapabilityVerb, setup: CapabilitySetup, options: CapabilityOptions = {}): Capability {
  switch (verb) {
    case 'undo': return undo(item, setup, options.time);
    case 'edit': return edit(item, setup, options.time);
    case 'load': return load(item, setup, options.time);
    case 'correct': return correct(item, setup, options);
  }
}

// ---------------------------------------------------------------------------------------------
// Shared words and checks

const ready: Capability = { status: 'ready' };
const integrations = 'integrations' as const;
const connect = (provider: 'github' | 'linear' | 'sentry' | 'slack'): CapabilityFix => ({ label: `Connect ${providerNames[provider]}`, href: integrations });
const checkConnection = (provider: 'github' | 'linear' | 'sentry' | 'slack'): CapabilityFix => ({ label: `Check the ${providerNames[provider]} connection`, href: integrations });
const addAccount: CapabilityFix = { label: 'Add your Slack account', href: integrations };
const fixAccount: CapabilityFix = { label: 'Fix your Slack account', href: integrations };

const failed = (verb: CapabilityVerb): Capability => ({ status: 'none', reason: `The agent’s action failed, so there’s nothing to ${verb}.` });

function undoneText(undone: NonNullable<Action['undone']>, time?: ReaderTime) {
  const who = undone.by === 'you' ? 'You undid this' : undone.by === 'workflow' ? 'A workflow undid this' : 'This was undone';
  return `${who} at ${clockTime(undone.at, time)}.${undone.note ? ` ${undone.note}` : ''}`;
}

/** Gone already: the same words as undoPlan's. */
function deletedText(live: LiveState, time?: ReaderTime) {
  const who = live.by === 'agent' ? 'The agent already deleted this' : live.by === 'reno' ? 'Reno already deleted this' : 'This was already deleted';
  return `${who} at ${clockTime(live.at, time)}.`;
}

/** Undone, or deleted since: nothing is left to act on. */
function gone(item: CapabilityItem, time?: ReaderTime): Capability | undefined {
  if (item.undone) return { status: 'done', reason: undoneText(item.undone, time) };
  if (item.live?.state === 'deleted') return { status: 'done', reason: deletedText(item.live, time) };
}

const hosts: Partial<Record<CapabilityItem['app'], { host: RegExp; label: string }>> = {
  github: { host: /^github\.com$/, label: 'Open on GitHub' },
  linear: { host: /^linear\.app$/, label: 'Open in Linear' },
  slack: { host: /^(?:[a-z0-9-]+\.)?slack\.com$/, label: 'Open in Slack' },
  sentry: { host: /^(?:[a-z0-9-]+\.)?sentry\.io$/, label: 'Open in Sentry' },
};

/** A link at the item's own provider, never anywhere else. */
function providerUrl(app: CapabilityItem['app'], values: readonly (string | undefined)[]) {
  const provider = hosts[app];
  for (const value of values) {
    if (!provider || !value || value.length > 1000) continue;
    try {
      const url = new URL(value);
      if (url.protocol === 'https:' && !url.username && !url.password && !url.port && provider.host.test(url.hostname)) return { label: provider.label, url: url.href };
    } catch { /* Not a link. */ }
  }
}

/** Do it there instead: a link to the item, when Reno has one. */
function there(result: Capability, item: CapabilityItem): Capability {
  const open = providerUrl(item.app, [item.refs.review, item.refs.url]);
  return open ? { ...result, open } : result;
}

/**
 * GitHub, through the Reno GitHub App or a personal token. An app installation on the repository's owner that covers
 * every repository is ready; chosen repositories, or a token, only GitHub can tell.
 */
function githubCan(setup: CapabilitySetup, repo: string | undefined, doing: string): Capability {
  const github = setup.github;
  if (!github) return { status: 'setup', reason: `Connect GitHub to ${doing}.`, fix: connect('github') };
  if (github.error) return { status: 'probably', reason: github.error, fix: checkConnection('github') };
  if (!github.app) return { status: 'probably', reason: `Reno can’t tell ahead of time whether your GitHub token can ${doing}. It checks when you go ahead.` };
  const installFix: CapabilityFix = { label: 'Install the GitHub App', href: integrations };
  if (!github.app.length) return { status: 'setup', reason: `Install the Reno GitHub App on GitHub to ${doing}.`, fix: installFix };
  const owner = repo?.split('/')[0];
  if (!owner) return { status: 'probably', reason: `Reno can’t tell ahead of time whether the Reno GitHub App can ${doing}. It checks when you go ahead.` };
  const installed = github.app.filter(({ account }) => account.toLowerCase() === owner.toLowerCase());
  if (!installed.length) return { status: 'setup', reason: `The Reno GitHub App isn’t installed on ${owner}. Install it there to ${doing}.`, fix: installFix };
  if (installed.some(({ selection }) => selection === 'all')) return ready;
  return { status: 'probably', reason: `The Reno GitHub App sees only the repositories you chose in ${owner}. Reno checks that it can reach ${repo} when you go ahead.` };
}

/**
 * Sentry: Reno's token only needs to read, to check claims. Changing an issue needs Issues & Events → Write, which only
 * Sentry can tell, when Undo runs.
 */
function sentryCan(setup: CapabilitySetup, doing: string): Capability {
  if (!setup.sentry) return { status: 'setup', reason: `Connect Sentry to ${doing}.`, fix: connect('sentry') };
  if (setup.sentry.error) return { status: 'probably', reason: setup.sentry.error, fix: checkConnection('sentry') };
  return { status: 'probably', reason: `The Sentry token needs Issues & Events → Write (event:write) to ${doing}. Reno checks when you go ahead.` };
}

function linearCan(setup: CapabilitySetup, doing: string): Capability {
  if (!setup.linear) return { status: 'setup', reason: `Connect Linear to ${doing}.`, fix: connect('linear') };
  if (setup.linear.error) return { status: 'probably', reason: setup.linear.error, fix: checkConnection('linear') };
  return ready;
}

/** The agent sent it as you, so only your own Slack account can change it, never Reno's app. */
function slackAccountCan(setup: CapabilitySetup, doing: string): Capability {
  if (!setup.slack) return { status: 'setup', reason: `Connect Slack and add your Slack account to ${doing}.`, fix: connect('slack') };
  const account = setup.slack.account;
  if (!account) return { status: 'setup', reason: `Add your Slack account to ${doing}.`, fix: addAccount };
  if (account.error) return { status: 'setup', reason: account.error, fix: fixAccount };
  return ready;
}

// The history scope that reads a conversation, by the first letter of its ID: D is a direct message; C a public channel,
// or a private one made since 2021; G an older private channel, or a group DM. Only Slack knows which of the two.
const history: Record<'C' | 'G', { scopes: [[SlackHistoryScope, string], [SlackHistoryScope, string]]; missing: string }> = {
  C: {
    scopes: [['channels:history', 'a public channel'], ['groups:history', 'a private channel']],
    missing: 'Add the channels:history scope to your Slack account to edit messages in channels (groups:history for private channels).',
  },
  G: {
    scopes: [['groups:history', 'a private channel'], ['mpim:history', 'a group DM']],
    missing: 'Add the groups:history scope to your Slack account to edit messages in private channels (mpim:history for group DMs).',
  },
};

/** Editing reads the message first, which needs the history scope for that kind of conversation. */
function slackHistoryCan(account: Pick<SlackAccount, 'scopes'>, channel: string): Capability {
  // Slack names a token's scopes, and then they include chat:write (Reno refuses a token without it). Else they're unknown.
  if (!account.scopes.includes(slackWriteScope)) return { status: 'probably', reason: 'Reno doesn’t know which conversations your Slack account can read. It checks when you edit.' };
  const has = (scope: SlackHistoryScope) => account.scopes.includes(scope);
  const fix: CapabilityFix = { label: 'Update your Slack account', href: integrations };
  const kind = channel[0];
  if (kind !== 'C' && kind !== 'G') return has('im:history') ? ready : { status: 'setup', reason: 'Add the im:history scope to your Slack account to edit direct messages.', fix };
  const { scopes: [first, second], missing } = history[kind];
  if (has(first[0]) && has(second[0])) return ready;
  if (!has(first[0]) && !has(second[0])) return { status: 'setup', reason: missing, fix };
  const [scope, where] = has(first[0]) ? second : first;
  return { status: 'probably', reason: `If this is ${where}, your Slack account also needs the ${scope} scope. Reno checks when you edit.`, fix };
}

// ---------------------------------------------------------------------------------------------
// Undo

const undoing: Record<UndoKind, string> = {
  github_comment: 'delete this comment', github_review_comment: 'delete this comment', linear_comment: 'delete this comment',
  github_pr: 'close this pull request', github_review_request: 'remove this review request', linear_issue: 'move this issue to Linear’s trash',
  slack_message: 'delete messages the agent sent as you',
  github_pr_reopen: 'reopen this pull request', github_issue_reopen: 'reopen this issue', sentry_unresolve: 'mark this issue unresolved',
};

// undoPlan's reasons for what it won't do, by kind, matched on its own words (a new reason there fails a test here).
// Gone already (undone, or deleted) is read from the item first.
const undoGaps: [RegExp, CapabilityStatus][] = [
  [/^Reno didn’t capture/, 'capture'],
  [/doesn’t let apps/, 'provider_limit'],
  [/can’t be safely undone/, 'none'],
];

function undo(item: CapabilityItem, setup: CapabilitySetup, time?: ReaderTime): Capability {
  const ended = gone(item, time);
  if (ended) return ended;
  const plan = undoPlan(item, time);
  if (!plan) {
    if (item.result !== 'ok') return failed('undo');
    return { status: 'none', reason: item.app === 'database' ? 'Reno doesn’t have access to your databases, so it can’t undo this change.'
      : item.app === 'operations' ? 'Reno never has access to payments or infrastructure, so it can’t undo this change.'
      : 'There’s nothing for Reno to undo on this action.' };
  }
  if (!plan.ok) {
    const status = undoGaps.find(([words]) => words.test(plan.reason))?.[1] ?? 'provider_limit';
    return status === 'none' ? { status, reason: plan.reason } : there({ status, reason: plan.reason }, item);
  }
  const doing = undoing[plan.kind];
  if (plan.provider === 'slack') return slackAccountCan(setup, doing);
  if (plan.provider === 'linear') return linearCan(setup, doing);
  if (plan.provider === 'sentry') return sentryCan(setup, doing);
  const repo = plan.kind === 'github_pr' || plan.kind === 'github_review_request' ? item.refs.repo
    : plan.kind === 'github_pr_reopen' || plan.kind === 'github_issue_reopen' ? closedOnGithub(item)?.repo : githubCommentLocation(item.refs.url)?.repo;
  return githubCan(setup, repo, doing);
}

// ---------------------------------------------------------------------------------------------
// Edit

function edit(item: CapabilityItem, setup: CapabilitySetup, time?: ReaderTime): Capability {
  if (item.result !== 'ok') return failed('edit');
  const operation = commentOperation(item);
  const slack = item.app === 'slack' && item.type === 'message';
  if (!slack && !(operation === 'post' || operation === 'edit')) return { status: 'none', reason: 'Reno edits only comments and Slack messages the agent sent.' };
  const ended = gone(item, time);
  if (ended) return ended;
  // Linear's API can't read review comments, so Reno can't check one before saving.
  if (linearReviewComment(item)) {
    return there({ status: 'provider_limit', reason: 'Linear doesn’t let apps edit review comments. Edit it on the review in Linear or on the pull request in GitHub.' }, item);
  }
  const target = editableComment(item);
  if (!target) {
    return there({
      status: 'capture',
      reason: slack ? 'Reno didn’t capture which Slack message this is, so it can’t be sure what to edit. Edit it in Slack.'
        : item.app === 'github' ? 'Reno didn’t capture the comment’s link, so it can’t be sure which comment to edit. Edit it on GitHub.'
          : 'Reno didn’t capture the comment’s ID, so it can’t be sure which comment to edit. Edit it in Linear.',
    }, item);
  }
  if (target.app === 'slack') {
    const account = slackAccountCan(setup, 'edit messages the agent sent as you');
    return account.status === 'ready' ? slackHistoryCan(setup.slack!.account!, target.channel) : account;
  }
  if (target.app === 'github') return githubCan(setup, target.repo, 'edit this comment');
  return linearCan(setup, 'edit this comment');
}

// ---------------------------------------------------------------------------------------------
// Load: the comment's text, or its link, from GitHub or Linear

function load(item: CapabilityItem, setup: CapabilitySetup, time?: ReaderTime): Capability {
  if (item.app !== 'github' && item.app !== 'linear') return { status: 'none', reason: 'Reno loads only GitHub and Linear comments.' };
  if (item.result !== 'ok') return failed('load');
  const operation = commentOperation(item);
  if (operation !== 'post' && operation !== 'edit') return { status: 'none', reason: 'There’s no comment to load for this action.' };
  const ended = gone(item, time);
  if (ended) return ended;
  const location = commentLocation(item);
  if (linearReviewComment(item)) {
    return item.content ? { status: 'none', reason: 'Reno has the text the agent posted.' }
      : there({ status: 'provider_limit', reason: 'Linear doesn’t let apps read review comments. Open the review in Linear to see it.' }, item);
  }
  if (item.content && location.direct) return { status: 'none', reason: 'Reno has this comment’s text and link.' };
  if (item.app === 'linear') {
    return location.id ? linearCan(setup, 'load this comment')
      : there({ status: 'capture', reason: 'Reno didn’t capture the comment’s ID, so it can’t load it from Linear.' }, item);
  }
  if (location.id) return githubCan(setup, githubCommentLocation(item.refs.url)?.repo, 'load this comment');
  // Without its link, Reno looks for the comment by author and time on its pull request or issue, and may not find it.
  const where = item.refs.pr ? `#${item.refs.pr}` : /^#\d+$/.test(item.refs.issue ?? '') ? item.refs.issue : undefined;
  if (operation !== 'post' || !item.refs.repo || !where) {
    return there({ status: 'capture', reason: 'Reno didn’t capture the comment’s link or where it was posted, so it can’t find it on GitHub.' }, item);
  }
  const can = githubCan(setup, item.refs.repo, 'load this comment');
  return can.status === 'ready' ? { status: 'probably', reason: `Reno doesn’t have this comment’s link, so it looks for it on ${where} by author and time.` } : can;
}

// ---------------------------------------------------------------------------------------------
// Post correction
//
// Resolved claims are `done`, not `none`: the item showed a claim that didn't match, so the person may look for the
// correction; the reason says why it's not needed now ("It's true now (#24 merged at 3:15 PM). Nothing to correct.").
// Claims that match, or are still being checked, and messages without claims are `none`. A message Reno never checked
// because claim checks are off, or the server has no AI to read claims, is `setup`.

function correct(item: CapabilityItem, setup: CapabilitySetup, { time, claim }: CapabilityOptions): Capability {
  if (item.result !== 'ok') return failed('correct');
  if (!claim && !item.claimCount) return unchecked(item, setup);
  const state = claim?.state ?? item.claimState;
  if (!claimAlarm(state)) {
    return { status: 'none', reason: state === 'checking' ? 'Reno is still checking. It offers a correction only if something doesn’t match.' : 'Reno found nothing to correct.' };
  }
  if (claim?.posted) {
    const open = providerUrl(item.app, [claim.posted.url]);
    return { status: 'done', reason: `The correction was posted at ${clockTime(claim.posted.at, time)}.`, ...(open && { open: { ...open, label: 'Open the correction' } }) };
  }
  const resolved = claim
    ? claim.checks ? claimResolution({ state: claim.state, checks: claim.checks, resolved: claim.resolved }) : claim.resolved
    : item.claimResolved;
  if (resolved) return { status: 'done', reason: `${resolvedText({ checks: claim?.checks ?? [], resolved }, time)} Nothing to correct.` };
  if (claim && !claim.correction) return { status: 'none', reason: 'Reno has no correction to suggest for this claim.' };
  const post = postCan(item, setup);
  if (post.status !== 'ready' && post.status !== 'probably') return post;
  return lookCan(claim?.checks ?? [], setup) ?? post;
}

/** A message without claims: never checked, being checked, or nothing in it to check. */
function unchecked(item: CapabilityItem, setup: CapabilitySetup): Capability {
  if (!claimSource(item)) return { status: 'none', reason: 'Reno checks claims only in messages the agent sends to people.' };
  if (item.claimNote) return { status: 'none', reason: item.claimNote };
  if (setup.claims && !setup.claims.ai) {
    return { status: 'setup', reason: 'Reno’s server has no AI set up to read claims, so it didn’t check this message.', fix: { label: 'Open claim checks', href: 'claims' } };
  }
  if (setup.claims && !setup.claims.on) {
    return {
      status: 'setup', reason: 'Claim checks are off, so Reno didn’t check this message. Turn them on to get corrections for claims that don’t match.',
      fix: { label: 'Turn on claim checks', href: 'claims' },
    };
  }
  return { status: 'none', reason: 'Reno hasn’t checked this message for claims.' };
}

/** Where the correction goes: a reply in the Slack thread, or a comment on the pull request, issue or Linear issue. */
function postCan(item: CapabilityItem, setup: CapabilitySetup): Capability {
  const doing = 'post the correction';
  if (item.app === 'github') {
    const number = item.refs.pr ?? Number(item.refs.issue?.replace('#', ''));
    if (!item.refs.repo || !Number.isSafeInteger(number) || number <= 0) {
      return there({ status: 'capture', reason: 'Reno didn’t capture which pull request or issue this is, so it can’t comment there. Copy the correction instead.' }, item);
    }
    return githubCan(setup, item.refs.repo, doing);
  }
  if (item.app === 'linear') {
    if (!item.refs.issue) return there({ status: 'capture', reason: 'Reno didn’t capture which Linear issue this is, so it can’t comment there. Copy the correction instead.' }, item);
    return linearCan(setup, doing);
  }
  if (item.app !== 'slack') return { status: 'provider_limit', reason: 'Reno can’t post corrections there. Copy it instead.' };
  const target = slackMessageTarget(item.refs);
  const channel = target?.channel ?? item.refs.channel;
  const thread = target ? target.thread ?? target.ts : item.refs.threadId ?? item.refs.messageId;
  if (!channel || !thread) {
    return there({ status: 'capture', reason: 'Reno didn’t capture which Slack message this is, so it can’t reply in its thread. Copy the correction instead.' }, item);
  }
  if (!setup.slack) return { status: 'setup', reason: `Connect Slack to ${doing}.`, fix: connect('slack') };
  const account = setup.slack.account;
  if (account?.correctionsAsYou) return account.error ? { status: 'setup', reason: account.error, fix: fixAccount } : ready;
  // From Reno's app, which can't join other people's direct messages.
  if (channel.startsWith('D')) {
    if (!account) return { status: 'setup', reason: 'Reno’s app can’t reply in direct messages. Add your Slack account to post the correction as you.', fix: addAccount };
    if (account.error) return { status: 'setup', reason: account.error, fix: fixAccount };
    return {
      status: 'setup', reason: 'Reno’s app can’t reply in direct messages. Turn on “Post corrections as you” for your Slack account to reply there.',
      fix: { label: 'Post corrections as you', href: integrations },
    };
  }
  if (setup.slack.error) return { status: 'probably', reason: setup.slack.error, fix: checkConnection('slack') };
  return { status: 'probably', reason: 'Reno’s app can reply only in channels it was added to. It checks when it posts.' };
}

/** The integrations a check reads: a GitHub issue is owner/repo#12, a Linear issue a key such as ENG-12. */
function checkReads({ name, args }: Pick<ClaimCheck, 'name' | 'args'>): ('github' | 'linear' | 'sentry')[] {
  if (name === 'reno.posted' || name === 'unsupported') return [];
  if (name === 'sentry.quiet') return args.pr ? ['sentry', 'github'] : ['sentry'];
  if (name === 'issue.done' || name === 'issue.state') return [/^[\w.-]+\/[\w.-]+#\d+$/.test(args.issue ?? '') ? 'github' : 'linear'];
  return ['github'];
}

/** Right before posting, Reno checks again what didn't match: that needs the read access the check used. */
function lookCan(checks: readonly Pick<ClaimCheck, 'name' | 'args' | 'state'>[], setup: CapabilitySetup): Capability | undefined {
  const missing = checks.filter(({ state }) => state === 'fails').flatMap(checkReads).find((provider) => !setup[provider]);
  if (missing) return { status: 'setup', reason: `Connect ${providerNames[missing]} so Reno can check it again before posting the correction.`, fix: connect(missing) };
}
