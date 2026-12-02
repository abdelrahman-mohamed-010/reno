// Reno's correction for a statement that didn't match: its text (never AI-written), the look right before posting it,
// and posting it where the agent made the statement: a Slack thread reply, or a GitHub or Linear comment. Used by "Post
// correction" (claims/review.ts) and the workflow steps. Never retried: a timed-out post may have landed.
import { ConvexError } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import {
  claimAlarm, claimResolution, correction, judgeNow, slackMessageTarget, type ClaimCheck, type ReaderTime,
} from '../../../packages/core/index';
import { decrypt } from '../../model/crypto';
import { githubAccess, type Installation } from '../../integrations/providers/githubApp';
import { github as githubApi, repoPath } from '../../integrations/providers/github';
import { linear as linearApi } from '../../integrations/providers/linear';
import { slackJson } from '../../integrations/providers/slack';
import { SlackAccountError, slackAccountProblem } from '../../integrations/providers/slackAccount';
import { lookAgain, openConnections, type CheckAccess } from './checks';

/** The provider a correction for this item is posted with, if Reno can post there. */
export const correctionProvider = (item: Pick<Doc<'actions'>, 'app'>) =>
  item.app === 'slack' || item.app === 'github' || item.app === 'linear' ? item.app : undefined;

type Statement = Pick<Doc<'statements'>, 'state' | 'checks' | 'at' | 'resolved'>;

/** When the message was posted, named in the correction in the reader's time zone; left out when Reno doesn't know one. */
export const saidAt = (claim: Pick<Doc<'statements'>, 'at'>, time?: ReaderTime) => time?.timeZone ? { at: claim.at, ...time } : undefined;

/**
 * The correction Reno offers for a statement: only for one that didn't match and still needs attention, never for one
 * that resolved (true now, holding again, its message deleted, marked wrong). `checks` replaces the statement's own, for
 * the checks a look right before posting found still don't match.
 */
export function correctionFor(claim: Statement, time?: ReaderTime, checks?: ClaimCheck[]): string | undefined {
  if (!claimAlarm(claim.state) || claimResolution({ state: claim.state, checks: claim.checks as ClaimCheck[], resolved: claim.resolved })) return undefined;
  return correction(checks ?? claim.checks as ClaimCheck[], { said: saidAt(claim, time), state: claim.state });
}

/**
 * Runs the statement's checks that didn't match again, judged now, right before a correction or an Undo: what it holds
 * now (nothing to act on), still doesn't (act on those), or couldn't be checked (don't act).
 */
export async function lookBeforeActing(claim: Pick<Doc<'statements'>, 'at' | 'checks'>, access: CheckAccess) {
  const checks = claim.checks as ClaimCheck[];
  const results = await lookAgain({ at: claim.at, checks }, await openConnections(access));
  return { look: judgeNow(checks, results), results };
}

/** A posted correction's reply: its status, and the JSON body when it succeeded. */
async function sent(request: Promise<Response>) {
  const response = await request;
  return { status: response.status, body: response.ok ? await response.json() as Record<string, unknown> : null };
}

export type CorrectionConnection = {
  encryptedToken: string; githubApp?: { installations: Installation[] };
  slackAccount?: { encryptedToken: string; correctionsAsYou?: boolean };
};

/** Slack corrections are written in the first person, so they go out as you when your Slack account is added. */
export const correctsAsYou = (item: Pick<Doc<'actions'>, 'app'>, connection: Pick<CorrectionConnection, 'slackAccount'>) =>
  item.app === 'slack' && Boolean(connection.slackAccount?.correctionsAsYou);

/**
 * Whose name a correction goes out under, as `postCorrectionText` posts it: yours (your Slack account, a personal GitHub
 * token, your Linear key) or Reno's app (the Slack bot, the Reno GitHub App, which `githubAccess` uses when it's connected).
 */
export function postsAs(item: Pick<Doc<'actions'>, 'app'>, connection: Pick<CorrectionConnection, 'githubApp' | 'slackAccount'>): 'you' | 'app' {
  if (item.app === 'slack') return correctsAsYou(item, connection) ? 'you' : 'app';
  if (item.app === 'github') return connection.githubApp ? 'app' : 'you';
  return 'you';
}

/** Posts `text` in reply to the item. Returns the comment's link when the provider gives one. */
export async function postCorrectionText(item: Pick<Doc<'actions'>, 'app' | 'refs'>, text: string, connection: CorrectionConnection): Promise<{ url?: string }> {
  const asYou = correctsAsYou(item, connection);
  // GitHub: a write token for this one repository. Through the app, the correction is posted as the app, not as you.
  const token = item.app === 'github' ? await githubAccess(connection, item.refs.repo ?? '', 'write')
    : await decrypt(asYou ? connection.slackAccount!.encryptedToken : connection.encryptedToken);
  let url: string | undefined;
  try {
    if (item.app === 'slack') {
      // The message's own channel and thread, from its timestamp or permalink; a reply's thread is its parent.
      const target = slackMessageTarget(item.refs);
      const channel = target?.channel ?? item.refs.channel;
      const thread = target ? target.thread ?? target.ts : item.refs.threadId ?? item.refs.messageId;
      if (!channel || !thread) throw new ConvexError('Reno doesn’t know which Slack message to reply to. Copy the correction instead.');
      const reply = await sent(slackJson('chat.postMessage', token, { channel, thread_ts: thread, text, unfurl_links: false }));
      if (!reply.body?.ok) {
        const code = typeof reply.body?.error === 'string' ? reply.body.error : 'unknown_error';
        if (asYou) throw new ConvexError(slackAccountProblem(new SlackAccountError(code), 'post'));
        throw new ConvexError(code === 'not_in_channel' || code === 'channel_not_found'
          ? 'Add the Reno app to that channel to post the correction.' : 'Slack didn’t accept the correction. Copy it instead.');
      }
    } else if (item.app === 'github') {
      const number = item.refs.pr ?? Number(item.refs.issue?.replace('#', ''));
      if (!item.refs.repo || !Number.isSafeInteger(number) || number <= 0) throw new ConvexError('Reno doesn’t know which pull request to comment on. Copy the correction instead.');
      const reply = await sent(githubApi(`repos/${repoPath(item.refs.repo)}/issues/${number}/comments`, { token, json: { body: text } }));
      if (reply.status !== 201) throw new ConvexError('The GitHub connection can’t comment there. It needs permission to write issues and pull requests.');
      url = typeof reply.body?.html_url === 'string' ? reply.body.html_url : undefined;
    } else if (item.app === 'linear') {
      if (!item.refs.issue) throw new ConvexError('Reno doesn’t know which Linear issue to comment on. Copy the correction instead.');
      const found = await sent(linearApi(token, 'query RenoIssueId($id: String!) { issue(id: $id) { id } }', { id: item.refs.issue }));
      const issueId = (found.body?.data as { issue?: { id?: string } } | undefined)?.issue?.id;
      if (!issueId) throw new ConvexError('The Linear connection can’t find that issue.');
      const reply = await sent(linearApi(token,
        'mutation RenoCorrection($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success comment { url } } }',
        { issueId, body: text }));
      const created = (reply.body?.data as { commentCreate?: { success?: boolean; comment?: { url?: string } } } | undefined)?.commentCreate;
      if (!created?.success) throw new ConvexError('Linear didn’t accept the comment. The connection may not be allowed to comment.');
      url = created.comment?.url;
    } else {
      throw new ConvexError('Reno can’t post corrections there. Copy it instead.');
    }
  } catch (error) {
    if (error instanceof ConvexError) throw error;
    throw new ConvexError('Reno couldn’t reach the service to post the correction. Try again.');
  }
  return { url: url && /^https:\/\//.test(url) ? url.slice(0, 1000) : undefined };
}
