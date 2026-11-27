import { describe, expect, it } from 'vitest';
import { capability, capabilitySetup, type CapabilityItem, type CapabilitySetup } from './capability';
import { undoPlan } from './undo';

const at = Date.UTC(2026, 10, 23, 15, 2);
const time = { timeZone: 'UTC' };
const base = { result: 'ok' as const, destination: '', refs: {} };
const item = (fields: Partial<CapabilityItem> & Pick<CapabilityItem, 'app' | 'type'>): CapabilityItem => ({ ...base, ...fields });

const githubComment = item({ app: 'github', type: 'add_issue_comment', refs: { url: 'https://github.com/acme/web/pull/24#issuecomment-41', repo: 'acme/web', pr: 24 } });
const githubReviewComment = item({ app: 'github', type: 'add_comment', refs: { url: 'https://github.com/acme/web/pull/24#discussion_r77' } });
const githubPr = item({ app: 'github', type: 'pr_open', refs: { repo: 'acme/web', pr: 24 } });
const linearComment = item({ app: 'linear', type: 'save_comment', refs: { commentId: '0f5c1b2a-1111-4222-8333-444455556666', issue: 'ENG-12' } });
const linearReview = item({ app: 'linear', type: 'save_diff_comment', refs: { review: 'https://linear.app/acme/review/fix-login-0123456789ab' } });
const linearIssue = item({ app: 'linear', type: 'issue_create', refs: { issue: 'ENG-12' } });
const slackMessage = (channel = 'C0123ABCD') => item({ app: 'slack', type: 'message', refs: { channel, messageId: '1795000000.000100' } });

const nothing: CapabilitySetup = {};
const tokens: CapabilitySetup = { github: {}, linear: {}, sentry: {}, slack: {} };
const githubApp = (account: string, selection: 'all' | 'selected'): CapabilitySetup => ({ github: { app: [{ account, selection }] } });
const slackAccount = (scopes: string[], extra: { error?: string; correctionsAsYou?: boolean } = {}): CapabilitySetup =>
  ({ slack: { account: { scopes: ['chat:write', ...scopes], correctionsAsYou: false, ...extra } }, github: {} });

describe('undo', () => {
  it('needs the provider connected, and says which one', () => {
    expect(capability(githubComment, 'undo', nothing)).toEqual({
      status: 'setup', reason: 'Connect GitHub to delete this comment.', fix: { label: 'Connect GitHub', href: 'integrations' },
    });
    expect(capability(githubPr, 'undo', nothing)).toMatchObject({ status: 'setup', reason: 'Connect GitHub to close this pull request.' });
    expect(capability(linearComment, 'undo', nothing)).toMatchObject({ status: 'setup', reason: 'Connect Linear to delete this comment.', fix: { label: 'Connect Linear' } });
    expect(capability(linearIssue, 'undo', nothing)).toMatchObject({ status: 'setup', reason: 'Connect Linear to move this issue to Linear’s trash.' });
  });

  it('removes a review request with GitHub connected, and says what to connect otherwise', () => {
    const asked = item({ app: 'github', type: 'review_request', refs: { repo: 'acme/web', pr: 24, reviewers: ['sam'] } });
    expect(capability(asked, 'undo', githubApp('acme', 'all'))).toEqual({ status: 'ready' });
    // A personal token can't show which repositories it covers ahead of time, as for closing a pull request.
    expect(capability(asked, 'undo', tokens)).toMatchObject({ status: 'probably' });
    expect(capability(asked, 'undo', nothing)).toMatchObject({ status: 'setup', reason: 'Connect GitHub to remove this review request.' });
    expect(capability(item({ app: 'github', type: 'review_request', refs: { repo: 'acme/web', pr: 24 } }), 'undo', tokens)).toMatchObject({ status: 'capture' });
  });

  it('reopens with GitHub connected for the closed item’s repository, and says what to capture otherwise', () => {
    const closed = item({ app: 'github', type: 'issue_close', refs: { repo: 'acme/web', issue: '#12' } });
    expect(capability(closed, 'undo', githubApp('acme', 'all'))).toEqual({ status: 'ready' });
    expect(capability(closed, 'undo', githubApp('other', 'all'))).toMatchObject({ status: 'setup', reason: expect.stringContaining('isn’t installed on acme') });
    expect(capability(closed, 'undo', nothing)).toMatchObject({ status: 'setup', reason: 'Connect GitHub to reopen this issue.' });
    expect(capability(item({ app: 'github', type: 'pr_close', refs: { pr: 24 } }), 'undo', tokens)).toMatchObject({ status: 'capture' });
  });

  it('marks a Sentry issue unresolved only with Sentry connected, and names the write scope it needs', () => {
    const resolved = item({ app: 'sentry', type: 'issue_resolve', refs: { issue: 'WEB-2' } });
    expect(capability(resolved, 'undo', nothing)).toEqual({
      status: 'setup', reason: 'Connect Sentry to mark this issue unresolved.', fix: { label: 'Connect Sentry', href: 'integrations' },
    });
    // Reno's Sentry token usually only reads: only Sentry can tell, when Undo runs.
    expect(capability(resolved, 'undo', tokens)).toEqual({
      status: 'probably', reason: 'The Sentry token needs Issues & Events → Write (event:write) to mark this issue unresolved. Reno checks when you go ahead.',
    });
    expect(capability(item({ app: 'sentry', type: 'issue_resolve', refs: {} }), 'undo', tokens)).toMatchObject({ status: 'capture' });
  });

  it('is ready with Linear, and with a GitHub App that covers every repository of the owner', () => {
    expect(capability(linearComment, 'undo', tokens)).toEqual({ status: 'ready' });
    expect(capability(linearIssue, 'undo', tokens)).toEqual({ status: 'ready' });
    expect(capability(githubComment, 'undo', githubApp('Acme', 'all'))).toEqual({ status: 'ready' });
    expect(capability(githubReviewComment, 'undo', githubApp('acme', 'all'))).toEqual({ status: 'ready' });
    expect(capability(githubPr, 'undo', githubApp('acme', 'all'))).toEqual({ status: 'ready' });
  });

  it('says “probably” when only GitHub can tell: a personal token, or an app on chosen repositories', () => {
    expect(capability(githubComment, 'undo', tokens)).toEqual({
      status: 'probably', reason: 'Reno can’t tell ahead of time whether your GitHub token can delete this comment. It checks when you go ahead.',
    });
    expect(capability(githubPr, 'undo', githubApp('acme', 'selected'))).toEqual({
      status: 'probably', reason: 'The Reno GitHub App sees only the repositories you chose in acme. Reno checks that it can reach acme/web when you go ahead.',
    });
  });

  it('asks to install the GitHub App where the repository lives', () => {
    expect(capability(githubComment, 'undo', githubApp('globex', 'all'))).toEqual({
      status: 'setup', reason: 'The Reno GitHub App isn’t installed on acme. Install it there to delete this comment.',
      fix: { label: 'Install the GitHub App', href: 'integrations' },
    });
    expect(capability(githubComment, 'undo', { github: { app: [] } })).toMatchObject({ status: 'setup', reason: 'Install the Reno GitHub App on GitHub to delete this comment.' });
  });

  it('passes on a problem the daily check found, without blocking: the action checks again', () => {
    const error = 'Reno couldn’t verify the Linear connection. Check the token and permissions.';
    expect(capability(linearComment, 'undo', { linear: { error } })).toEqual({
      status: 'probably', reason: error, fix: { label: 'Check the Linear connection', href: 'integrations' },
    });
  });

  it('deletes Slack messages only with your own Slack account', () => {
    expect(capability(slackMessage(), 'undo', nothing)).toEqual({
      status: 'setup', reason: 'Connect Slack and add your Slack account to delete messages the agent sent as you.', fix: { label: 'Connect Slack', href: 'integrations' },
    });
    expect(capability(slackMessage(), 'undo', { slack: {} })).toEqual({
      status: 'setup', reason: 'Add your Slack account to delete messages the agent sent as you.', fix: { label: 'Add your Slack account', href: 'integrations' },
    });
    const error = 'Your Slack user token stopped working. Paste a new one in Settings → Integrations → Slack.';
    expect(capability(slackMessage(), 'undo', slackAccount([], { error }))).toEqual({
      status: 'setup', reason: error, fix: { label: 'Fix your Slack account', href: 'integrations' },
    });
    // Deleting needs no history scope.
    expect(capability(slackMessage('D0123ABCD'), 'undo', slackAccount([]))).toEqual({ status: 'ready' });
  });

  it('says when Reno didn’t record what it needs, with a link to do it there', () => {
    expect(capability(item({ app: 'github', type: 'add_issue_comment', refs: { url: 'https://github.com/acme/web/pull/24', pr: 24 } }), 'undo', tokens)).toEqual({
      status: 'capture', reason: 'Reno didn’t capture the comment’s link, so it can’t be sure which comment to delete. Delete it on GitHub.',
      open: { label: 'Open on GitHub', url: 'https://github.com/acme/web/pull/24' },
    });
    expect(capability(item({ app: 'slack', type: 'message', refs: { url: 'https://acme.slack.com/archives/C0123ABCD' } }), 'undo', slackAccount([]))).toEqual({
      status: 'capture', reason: 'Reno didn’t capture which Slack message this is, so it can’t be sure what to delete. Delete it in Slack.',
      open: { label: 'Open in Slack', url: 'https://acme.slack.com/archives/C0123ABCD' },
    });
    expect(capability(item({ app: 'linear', type: 'issue_create' }), 'undo', tokens)).toEqual({
      status: 'capture', reason: 'Reno didn’t capture the new issue’s ID. Delete it in Linear.',
    });
    // Never a link to somewhere else.
    expect(capability(item({ app: 'github', type: 'pr_open', refs: { url: 'https://evil.example/acme/web/pull/24' } }), 'undo', tokens)).not.toHaveProperty('open');
  });

  it('says when the provider doesn’t allow it', () => {
    expect(capability(linearReview, 'undo', tokens)).toEqual({
      status: 'provider_limit', reason: 'Linear doesn’t let apps delete review comments. Delete it on the review in Linear or on the pull request in GitHub.',
      open: { label: 'Open in Linear', url: 'https://linear.app/acme/review/fix-login-0123456789ab' },
    });
  });

  it('shows nothing for pushes, merges, database changes and failed actions, with the reason kept for a tooltip', () => {
    expect(capability(item({ app: 'github', type: 'push' }), 'undo', tokens)).toEqual({
      status: 'none', reason: 'Pushes, merges and branch deletes can’t be safely undone with one click. Revert them in Git or on GitHub.',
    });
    expect(capability(item({ app: 'github', type: 'pr_merge' }), 'undo', tokens)).toMatchObject({ status: 'none' });
    expect(capability(item({ app: 'database', type: 'database_change' }), 'undo', tokens)).toEqual({
      status: 'none', reason: 'Reno doesn’t have access to your databases, so it can’t undo this change.',
    });
    expect(capability({ ...githubComment, result: 'error' }, 'undo', tokens)).toEqual({ status: 'none', reason: 'The agent’s action failed, so there’s nothing to undo.' });
    expect(capability(item({ app: 'linear', type: 'issue_update', refs: { issue: 'ENG-12' } }), 'undo', tokens)).toEqual({
      status: 'none', reason: 'There’s nothing for Reno to undo on this action.',
    });
  });

  it('is done once undone, saying by whom and when', () => {
    expect(capability({ ...githubComment, undone: { at, by: 'you' } }, 'undo', tokens, { time })).toEqual({ status: 'done', reason: 'You undid this at 3:02 PM.' });
    expect(capability({ ...githubComment, undone: { at, by: 'workflow', runId: 'run-1' } }, 'undo', tokens, { time })).toEqual({ status: 'done', reason: 'A workflow undid this at 3:02 PM.' });
    expect(capability({ ...githubComment, undone: { at, note: 'It was already deleted.' } }, 'undo', tokens, { time }))
      .toEqual({ status: 'done', reason: 'This was undone at 3:02 PM. It was already deleted.' });
  });

  it('is done once deleted, by the agent or someone else, in undoPlan’s own words', () => {
    const byAgent = { ...githubComment, live: { state: 'deleted' as const, by: 'agent' as const, at } };
    expect(capability(byAgent, 'undo', tokens, { time })).toEqual({ status: 'done', reason: 'The agent already deleted this at 3:02 PM.' });
    expect(capability(byAgent, 'undo', tokens, { time }).reason).toBe((undoPlan(byAgent, time) as { reason: string }).reason);
    expect(capability({ ...slackMessage(), live: { state: 'deleted', by: 'someone', at } }, 'undo', nothing, { time }))
      .toEqual({ status: 'done', reason: 'This was already deleted at 3:02 PM.' });
    // Edited by someone is still there: Undo stays possible, and its confirm warns.
    expect(capability({ ...linearComment, live: { state: 'edited', by: 'someone', at } }, 'undo', tokens)).toEqual({ status: 'ready' });
  });
});

describe('edit', () => {
  it('edits GitHub and Linear comments with the connection', () => {
    expect(capability(githubComment, 'edit', nothing)).toMatchObject({ status: 'setup', reason: 'Connect GitHub to edit this comment.' });
    expect(capability(githubComment, 'edit', githubApp('acme', 'all'))).toEqual({ status: 'ready' });
    expect(capability(githubComment, 'edit', tokens)).toMatchObject({ status: 'probably' });
    expect(capability(linearComment, 'edit', tokens)).toEqual({ status: 'ready' });
    expect(capability(item({ app: 'linear', type: 'update_comment', refs: linearComment.refs }), 'edit', tokens)).toEqual({ status: 'ready' });
  });

  it('can’t edit Linear review comments, or a comment Reno can’t pin down', () => {
    expect(capability(linearReview, 'edit', tokens)).toMatchObject({
      status: 'provider_limit', reason: 'Linear doesn’t let apps edit review comments. Edit it on the review in Linear or on the pull request in GitHub.',
    });
    expect(capability(item({ app: 'github', type: 'add_issue_comment', refs: { pr: 24 } }), 'edit', tokens)).toEqual({
      status: 'capture', reason: 'Reno didn’t capture the comment’s link, so it can’t be sure which comment to edit. Edit it on GitHub.',
    });
    expect(capability(item({ app: 'linear', type: 'save_comment', refs: { issue: 'ENG-12' } }), 'edit', tokens)).toMatchObject({
      status: 'capture', reason: 'Reno didn’t capture the comment’s ID, so it can’t be sure which comment to edit. Edit it in Linear.',
    });
    expect(capability(item({ app: 'slack', type: 'message' }), 'edit', slackAccount(['im:history']))).toMatchObject({
      status: 'capture', reason: 'Reno didn’t capture which Slack message this is, so it can’t be sure what to edit. Edit it in Slack.',
    });
  });

  it('edits Slack messages with your account and the history scope for that kind of conversation', () => {
    expect(capability(slackMessage(), 'edit', { slack: {} })).toMatchObject({ status: 'setup', reason: 'Add your Slack account to edit messages the agent sent as you.' });
    expect(capability(slackMessage('D0123ABCD'), 'edit', slackAccount([]))).toEqual({
      status: 'setup', reason: 'Add the im:history scope to your Slack account to edit direct messages.', fix: { label: 'Update your Slack account', href: 'integrations' },
    });
    expect(capability(slackMessage('D0123ABCD'), 'edit', slackAccount(['im:history']))).toEqual({ status: 'ready' });
    expect(capability(slackMessage('C0123ABCD'), 'edit', slackAccount(['channels:history', 'groups:history']))).toEqual({ status: 'ready' });
    expect(capability(slackMessage('C0123ABCD'), 'edit', slackAccount([]))).toMatchObject({
      status: 'setup', reason: 'Add the channels:history scope to your Slack account to edit messages in channels (groups:history for private channels).',
    });
    expect(capability(slackMessage('G0123ABCD'), 'edit', slackAccount([]))).toMatchObject({
      status: 'setup', reason: 'Add the groups:history scope to your Slack account to edit messages in private channels (mpim:history for group DMs).',
    });
  });

  it('says “probably” when Slack alone can tell which scope a conversation needs', () => {
    expect(capability(slackMessage('C0123ABCD'), 'edit', slackAccount(['channels:history']))).toMatchObject({
      status: 'probably', reason: 'If this is a private channel, your Slack account also needs the groups:history scope. Reno checks when you edit.',
    });
    expect(capability(slackMessage('G0123ABCD'), 'edit', slackAccount(['groups:history']))).toMatchObject({
      status: 'probably', reason: 'If this is a group DM, your Slack account also needs the mpim:history scope. Reno checks when you edit.',
    });
    // Slack didn't name the token's scopes: Reno doesn't guess.
    expect(capability(slackMessage('D0123ABCD'), 'edit', { slack: { account: { scopes: [], correctionsAsYou: false } } })).toEqual({
      status: 'probably', reason: 'Reno doesn’t know which conversations your Slack account can read. It checks when you edit.',
    });
  });

  it('is done when it’s gone, and shows nothing for what can’t be edited', () => {
    expect(capability({ ...githubComment, live: { state: 'deleted', by: 'agent', at } }, 'edit', tokens, { time }))
      .toEqual({ status: 'done', reason: 'The agent already deleted this at 3:02 PM.' });
    expect(capability({ ...slackMessage(), undone: { at, by: 'you' } }, 'edit', slackAccount(['channels:history']), { time }))
      .toEqual({ status: 'done', reason: 'You undid this at 3:02 PM.' });
    expect(capability(githubPr, 'edit', tokens)).toEqual({ status: 'none', reason: 'Reno edits only comments and Slack messages the agent sent.' });
    expect(capability(item({ app: 'github', type: 'push' }), 'edit', tokens)).toMatchObject({ status: 'none' });
    expect(capability({ ...linearComment, result: 'error' }, 'edit', tokens)).toEqual({ status: 'none', reason: 'The agent’s action failed, so there’s nothing to edit.' });
  });
});

describe('load', () => {
  it('loads a comment by its exact link or ID', () => {
    expect(capability(githubComment, 'load', nothing)).toEqual({
      status: 'setup', reason: 'Connect GitHub to load this comment.', fix: { label: 'Connect GitHub', href: 'integrations' },
    });
    expect(capability(githubComment, 'load', githubApp('acme', 'all'))).toEqual({ status: 'ready' });
    expect(capability(linearComment, 'load', nothing)).toMatchObject({ status: 'setup', reason: 'Connect Linear to load this comment.' });
    expect(capability(linearComment, 'load', tokens)).toEqual({ status: 'ready' });
  });

  it('looks for a GitHub comment without its link, which may not find it', () => {
    const unlinked = item({ app: 'github', type: 'add_issue_comment', refs: { repo: 'acme/web', pr: 24 } });
    expect(capability(unlinked, 'load', githubApp('acme', 'all'))).toEqual({
      status: 'probably', reason: 'Reno doesn’t have this comment’s link, so it looks for it on #24 by author and time.',
    });
    expect(capability(item({ app: 'github', type: 'add_issue_comment', refs: { pr: 24 } }), 'load', tokens)).toEqual({
      status: 'capture', reason: 'Reno didn’t capture the comment’s link or where it was posted, so it can’t find it on GitHub.',
    });
  });

  it('has nothing to load when Reno has the text and the link, and none for other kinds', () => {
    expect(capability({ ...githubComment, content: 'Merged #24, CI is green.' }, 'load', tokens)).toMatchObject({ status: 'none' });
    expect(capability({ ...linearReview, content: 'Looks good.' }, 'load', tokens)).toMatchObject({ status: 'none' });
    expect(capability(linearReview, 'load', tokens)).toMatchObject({
      status: 'provider_limit', reason: 'Linear doesn’t let apps read review comments. Open the review in Linear to see it.',
      open: { url: 'https://linear.app/acme/review/fix-login-0123456789ab' },
    });
    expect(capability(slackMessage(), 'load', tokens)).toEqual({ status: 'none', reason: 'Reno loads only GitHub and Linear comments.' });
    expect(capability({ ...githubComment, live: { state: 'deleted', by: 'someone', at } }, 'load', tokens, { time }))
      .toEqual({ status: 'done', reason: 'This was already deleted at 3:02 PM.' });
  });
});

describe('correct', () => {
  const merged = { name: 'pr.merged' as const, args: { repo: 'acme/web', pr: 24 }, state: 'fails' as const };
  const alarm = { state: 'false' as const, checks: [merged], correction: 'Correction: #24 wasn’t merged when this was posted (3:02 PM).' };
  const slackClaim = { ...slackMessage(), content: '#24 is merged and CI is green.', claimCount: 1, claimState: 'false' as const };
  const githubClaim = { ...githubComment, content: '#24 is merged and CI is green.', claimCount: 1, claimState: 'false' as const };

  it('shows nothing without a claim to correct', () => {
    expect(capability(item({ app: 'github', type: 'push' }), 'correct', tokens)).toEqual({ status: 'none', reason: 'Reno checks claims only in messages the agent sends to people.' });
    expect(capability({ ...slackMessage(), content: 'Thanks, everyone!' }, 'correct', { ...tokens, claims: { on: true, ai: true } }))
      .toEqual({ status: 'none', reason: 'Reno hasn’t checked this message for claims.' });
    expect(capability({ ...slackMessage(), content: 'Thanks for the review, all.', claimNote: 'Reno read this message and found no claims it can check.' }, 'correct', tokens))
      .toEqual({ status: 'none', reason: 'Reno read this message and found no claims it can check.' });
    expect(capability({ ...githubClaim, claimState: 'true' }, 'correct', tokens)).toEqual({ status: 'none', reason: 'Reno found nothing to correct.' });
    expect(capability(githubClaim, 'correct', tokens, { claim: { state: 'checking', checks: [] } })).toMatchObject({ status: 'none' });
    expect(capability(githubClaim, 'correct', tokens, { claim: { ...alarm, correction: undefined } }))
      .toEqual({ status: 'none', reason: 'Reno has no correction to suggest for this claim.' });
  });

  it('says when claim checks are off or the server has no AI, so a message was never checked', () => {
    const message = { ...slackMessage(), content: '#24 is merged and CI is green.' };
    expect(capability(message, 'correct', { ...tokens, claims: { on: false, ai: true } })).toEqual({
      status: 'setup', reason: 'Claim checks are off, so Reno didn’t check this message. Turn them on to get corrections for claims that don’t match.',
      fix: { label: 'Turn on claim checks', href: 'claims' },
    });
    expect(capability(message, 'correct', { ...tokens, claims: { on: true, ai: false } })).toEqual({
      status: 'setup', reason: 'Reno’s server has no AI set up to read claims, so it didn’t check this message.', fix: { label: 'Open claim checks', href: 'claims' },
    });
  });

  it('is done once the correction was posted, with a link to it', () => {
    expect(capability(githubClaim, 'correct', tokens, { time, claim: { ...alarm, posted: { at, url: 'https://github.com/acme/web/pull/24#issuecomment-99' } } })).toEqual({
      status: 'done', reason: 'The correction was posted at 3:02 PM.', open: { label: 'Open the correction', url: 'https://github.com/acme/web/pull/24#issuecomment-99' },
    });
  });

  it('is done once the claim resolved: true now, fixed, deleted, or marked wrong', () => {
    const since = Date.UTC(2026, 10, 23, 15, 15);
    const held = { ...alarm, checks: [{ ...merged, later: { runs: 1, heldAt: since, since } }] };
    expect(capability(githubClaim, 'correct', tokens, { time, claim: held })).toEqual({
      status: 'done', reason: 'It’s true now (#24 merged at 3:15 PM). Nothing to correct.',
    });
    expect(capability(githubClaim, 'correct', tokens, { time, claim: { ...alarm, resolved: { at, reason: 'marked_wrong' } } }))
      .toEqual({ status: 'done', reason: 'You marked Reno’s result wrong. Nothing to correct.' });
    // Without the statement, the item's own resolution says it.
    expect(capability({ ...githubClaim, claimResolved: { at, reason: 'message_gone' } }, 'correct', tokens, { time }))
      .toEqual({ status: 'done', reason: 'The message was deleted at 3:02 PM. Nothing to correct.' });
  });

  it('posts on GitHub and Linear with the connection', () => {
    expect(capability(githubClaim, 'correct', nothing, { claim: alarm })).toMatchObject({ status: 'setup', reason: 'Connect GitHub to post the correction.' });
    expect(capability(githubClaim, 'correct', githubApp('acme', 'all'), { claim: alarm })).toEqual({ status: 'ready' });
    expect(capability(githubClaim, 'correct', tokens, { claim: alarm })).toMatchObject({ status: 'probably' });
    const linearClaim = { ...linearComment, content: 'ENG-12 is done and shipped.', claimCount: 1, claimState: 'false' as const };
    const done = { state: 'false' as const, checks: [{ name: 'issue.done' as const, args: { issue: 'ENG-12' }, state: 'fails' as const }], correction: 'Correction: ENG-12 wasn’t done when this was posted.' };
    expect(capability(linearClaim, 'correct', { linear: {} }, { claim: done })).toEqual({ status: 'ready' });
    expect(capability({ ...linearClaim, refs: { commentId: linearComment.refs.commentId } }, 'correct', tokens, { claim: done })).toMatchObject({
      status: 'capture', reason: 'Reno didn’t capture which Linear issue this is, so it can’t comment there. Copy the correction instead.',
    });
  });

  it('needs read access to check the claim again right before posting', () => {
    expect(capability(slackClaim, 'correct', { slack: {} }, { claim: alarm })).toEqual({
      status: 'setup', reason: 'Connect GitHub so Reno can check it again before posting the correction.', fix: { label: 'Connect GitHub', href: 'integrations' },
    });
    const quiet = { state: 'broke_later' as const, checks: [{ name: 'sentry.quiet' as const, args: { issue: 'WEB-3' }, state: 'fails' as const }], correction: 'Update: Sentry WEB-3 had new errors after the fix.' };
    expect(capability(slackClaim, 'correct', { slack: {}, github: {} }, { claim: quiet })).toMatchObject({ status: 'setup', fix: { label: 'Connect Sentry' } });
  });

  it('replies in Slack as you, or from Reno’s app where it was added', () => {
    expect(capability(slackClaim, 'correct', { github: {} }, { claim: alarm })).toMatchObject({ status: 'setup', reason: 'Connect Slack to post the correction.' });
    expect(capability(slackClaim, 'correct', { slack: {}, github: {} }, { claim: alarm })).toEqual({
      status: 'probably', reason: 'Reno’s app can reply only in channels it was added to. It checks when it posts.',
    });
    expect(capability(slackClaim, 'correct', slackAccount([], { correctionsAsYou: true }), { claim: alarm })).toEqual({ status: 'ready' });
    expect(capability(slackClaim, 'correct', slackAccount([], { correctionsAsYou: true, error: 'Your Slack user token stopped working. Paste a new one in Settings → Integrations → Slack.' }), { claim: alarm }))
      .toMatchObject({ status: 'setup', fix: { label: 'Fix your Slack account' } });
  });

  it('can’t reply in a direct message from Reno’s app', () => {
    const dm = { ...slackClaim, refs: { channel: 'D0123ABCD', messageId: '1795000000.000100' } };
    expect(capability(dm, 'correct', { slack: {}, github: {} }, { claim: alarm })).toEqual({
      status: 'setup', reason: 'Reno’s app can’t reply in direct messages. Add your Slack account to post the correction as you.',
      fix: { label: 'Add your Slack account', href: 'integrations' },
    });
    expect(capability(dm, 'correct', slackAccount([]), { claim: alarm })).toEqual({
      status: 'setup', reason: 'Reno’s app can’t reply in direct messages. Turn on “Post corrections as you” for your Slack account to reply there.',
      fix: { label: 'Post corrections as you', href: 'integrations' },
    });
  });

  it('can’t reply to a Slack message Reno can’t pin down', () => {
    expect(capability({ ...slackClaim, refs: {} }, 'correct', slackAccount([], { correctionsAsYou: true }), { claim: alarm })).toEqual({
      status: 'capture', reason: 'Reno didn’t capture which Slack message this is, so it can’t reply in its thread. Copy the correction instead.',
    });
  });

  it('works from the item alone, before its statements load', () => {
    expect(capability(githubClaim, 'correct', githubApp('acme', 'all'))).toEqual({ status: 'ready' });
    expect(capability({ ...githubClaim, result: 'error' }, 'correct', tokens)).toEqual({ status: 'none', reason: 'The agent’s action failed, so there’s nothing to correct.' });
  });
});

describe('capabilitySetup', () => {
  it('builds the setup from the workspace snapshot, never with a token', () => {
    const setup = capabilitySetup([
      { provider: 'github', connected: true, githubApp: { installations: [{ account: 'acme', type: 'Organization', selection: 'all' }] } },
      { provider: 'linear', connected: true, error: 'Reno couldn’t verify the Linear connection. Check the token and permissions.' },
      { provider: 'sentry', connected: false },
      { provider: 'slack', connected: true, slackAccount: { id: 'U0123ABCD', scopes: ['chat:write', 'im:history'], correctionsAsYou: true, warning: 'Extra scopes' } },
    ], { on: true, ai: true });
    expect(setup).toEqual({
      github: { app: [{ account: 'acme', selection: 'all' }] },
      linear: { error: 'Reno couldn’t verify the Linear connection. Check the token and permissions.' },
      slack: { account: { scopes: ['chat:write', 'im:history'], correctionsAsYou: true } },
      claims: { on: true, ai: true },
    });
    expect(capabilitySetup([{ provider: 'github', connected: true }])).toEqual({ github: {} });
  });
});
