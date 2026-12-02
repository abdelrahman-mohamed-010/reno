// The person's own Slack account (a user token). It is used only for these calls, and only on messages Reno captured
// the agent sending: read one before editing it, edit it, delete it, reply in its thread with a correction, and (with
// im:read) see who a direct message the bot isn't in was with (slackDirectory.ts). Alerts, digests and DMs keep using
// the bot. See docs/slack-as-you.md.
import { slackHistoryScopes, slackWriteScope, type SlackMessageTarget } from '../../../packages/core/index';
import { jsonBody, readRetry } from './http';
import { slackForm, slackGet, slackJson } from './slack';

/** Slack's own error code, such as `cant_delete_message`, and the scope it asked for when one was missing. */
export class SlackAccountError extends Error {
  constructor(readonly code: string, readonly needed?: string) {
    super(`Slack: ${code}`);
  }
}

type Reply = Record<string, unknown> & { ok?: boolean; error?: string; needed?: string };

async function call(request: Promise<Response>) {
  const response = await request;
  if (response.status === 429) throw new SlackAccountError('ratelimited');
  const body = await jsonBody(response) as Reply | null;
  if (!body) throw new SlackAccountError('no_response');
  if (!body.ok) throw new SlackAccountError(body.error ?? 'unknown_error', typeof body.needed === 'string' ? body.needed : undefined);
  return { body, scopes: response.headers.get('x-oauth-scopes') };
}

/** Who the token belongs to, in which Slack workspace, and what it may do. */
export async function checkSlackAccount(token: string) {
  const { body, scopes } = await call(slackForm('auth.test', token, {}, readRetry));
  return {
    team: String(body.team_id ?? ''), id: String(body.user_id ?? ''), name: typeof body.user === 'string' ? body.user : undefined,
    // Slack names a token's scopes on every reply. Undefined when it didn't, so nothing is refused on a guess.
    scopes: scopes === null ? undefined : scopes.split(',').map((scope) => scope.trim()).filter(Boolean),
  };
}

export const canWrite = (scopes?: readonly string[]) => !scopes || scopes.includes(slackWriteScope);
export const readableKinds = (scopes: readonly string[]) =>
  Object.entries(slackHistoryScopes).filter(([scope]) => scopes.includes(scope)).map(([, kind]) => kind);

/** The message as Slack has it now. Its thread is read so a reply in a thread is found too. */
export async function readSlackMessage(token: string, target: SlackMessageTarget) {
  const { body } = await call(slackGet('conversations.replies', token, {
    channel: target.channel, ts: target.thread ?? target.ts, oldest: target.ts, latest: target.ts, inclusive: 'true', limit: '5',
  }, readRetry));
  const messages = Array.isArray(body.messages) ? body.messages as Record<string, unknown>[] : [];
  const message = messages.find((row) => row.ts === target.ts);
  if (!message) throw new SlackAccountError('message_not_found');
  const edited = message.edited && typeof message.edited === 'object' ? (message.edited as { ts?: unknown }).ts : undefined;
  return {
    text: typeof message.text === 'string' ? message.text : '', user: typeof message.user === 'string' ? message.user : undefined,
    edited: typeof edited === 'string' ? edited : undefined, bot: typeof message.bot_id === 'string',
    // A deleted message that had replies stays as "This message was deleted." so its thread does.
    tombstone: message.subtype === 'tombstone',
  };
}

/** Whether your account still sees the conversation: one message of its history, with the same history scope. */
export async function slackConversationVisible(token: string, channel: string) {
  try {
    await call(slackGet('conversations.history', token, { channel, limit: '1' }, readRetry));
    return true;
  } catch {
    return false;
  }
}

/** Replaces the message's text. Never retried: the edit may have landed. Returns the text Slack saved. */
export async function updateSlackMessage(token: string, target: SlackMessageTarget, text: string) {
  const { body } = await call(slackJson('chat.update', token, { channel: target.channel, ts: target.ts, text }));
  return typeof body.text === 'string' ? body.text : text;
}

/** Deletes the message. Never retried. Resolves false when it was already gone. */
export async function deleteSlackMessage(token: string, target: SlackMessageTarget) {
  try {
    await call(slackJson('chat.delete', token, { channel: target.channel, ts: target.ts }));
    return true;
  } catch (error) {
    if (error instanceof SlackAccountError && error.code === 'message_not_found') return false;
    throw error;
  }
}

const notAllowed: Record<string, string> = {
  delete: 'Your Slack workspace doesn’t let you delete this message. Delete it in Slack, or ask a workspace admin.',
  edit: 'Your Slack workspace doesn’t let you edit this message. Edit it in Slack, or ask a workspace admin.',
};

/** What to tell the person when Slack refused, in words they can act on. */
export function slackAccountProblem(error: unknown, action: 'delete' | 'edit' | 'read' | 'post') {
  if (!(error instanceof SlackAccountError)) return 'Reno couldn’t reach Slack. Nothing was changed. Try again.';
  switch (error.code) {
    case 'cant_delete_message':
    case 'cant_update_message':
      return notAllowed[action] ?? notAllowed.edit;
    case 'edit_window_closed':
      return 'Your Slack workspace’s time limit for editing messages has passed. Edit it in Slack if you still can.';
    case 'message_not_found':
    case 'thread_not_found':
      return 'The message isn’t in Slack any more.';
    case 'channel_not_found':
    case 'not_in_channel':
      return 'Your Slack account can’t see that conversation.';
    case 'is_archived':
    case 'is_inactive':
      return 'That conversation is archived, so Slack doesn’t allow changes.';
    case 'missing_scope':
      return action === 'read' || action === 'edit'
        ? `To edit messages here, add ${error.needed ?? 'a history scope'} under User Token Scopes in your Slack app, reinstall it, and paste the new user token in Integrations.`
        : `Add ${error.needed ?? slackWriteScope} under User Token Scopes in your Slack app, reinstall it, and paste the new user token in Integrations.`;
    case 'invalid_auth':
    case 'not_authed':
    case 'token_revoked':
    case 'token_expired':
    case 'account_inactive':
      return 'Your Slack user token stopped working. Paste a new one in Settings → Integrations → Slack.';
    case 'ratelimited':
      return 'Slack is limiting requests right now. Try again in a minute.';
    case 'msg_too_long':
      return 'Slack says the message is too long.';
    default:
      return `Slack didn’t accept it (${error.code}). Nothing was changed.`;
  }
}
