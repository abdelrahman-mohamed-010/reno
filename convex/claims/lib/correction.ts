// Posting Reno's correction where the agent made the statement: a Slack thread reply, or a GitHub or Linear comment.
// Used by "Post correction" (claims/review.ts) and the workflow step. Never retried: a timed-out post may have landed.
import { ConvexError } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import { slackMessageTarget } from '../../../packages/core/index';
import { decrypt } from '../../model/crypto';
import { githubAccess, type Installation } from '../../integrations/providers/githubApp';
import { github as githubApi, repoPath } from '../../integrations/providers/github';
import { linear as linearApi } from '../../integrations/providers/linear';
import { slackJson } from '../../integrations/providers/slack';
import { SlackAccountError, slackAccountProblem } from '../../integrations/providers/slackAccount';

/** The provider a correction for this item is posted with, if Reno can post there. */
export const correctionProvider = (item: Pick<Doc<'actions'>, 'app'>) =>
  item.app === 'slack' || item.app === 'github' || item.app === 'linear' ? item.app : undefined;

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
export const correctsAsYou = (item: Pick<Doc<'actions'>, 'app'>, connection: CorrectionConnection) =>
  item.app === 'slack' && Boolean(connection.slackAccount?.correctionsAsYou);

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
