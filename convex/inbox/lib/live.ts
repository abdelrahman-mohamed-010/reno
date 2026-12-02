// The message the agent sent, as it is now: still there, edited or deleted outside Reno (by a person on the website, a
// teammate, a moderator, another tool), or "can't tell". Undo reads comments with the same looks (lib/undo.ts), so what
// it finds and what the item shows agree. Reno looks when you open an item (at most every five minutes), at +1 h, +6 h
// and +24 h while it is in Needs attention, and right before Undo or a correction; never for every item.
// Only proof changes anything: "not found" counts as deleted only while the connection still sees where it was (the
// repository, the Linear issue or its team, the Slack conversation). Anything else is "can't tell", with why.
import { ConvexError, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { ActionCtx, MutationCtx, QueryCtx } from '../../_generated/server';
import { internal } from '../../_generated/api';
import {
  claimAlarm, claimResolution, clockTime, editableComment, editRemoved, failureStands, postedSecret, providerNames, redact, repeatStands, slackTextForEditing,
  type ClaimCheck, type ClaimResolution, type LiveState, type ReaderTime, type SlackMessageTarget, type UndoKind,
} from '../../../packages/core/index';
import { githubCommentLocation, linearCommentId, linearCommentLocation, linearIssueKey } from '../../../packages/core/comments';
import { decrypt } from '../../model/crypto';
import { loadSettings } from '../../model/settings';
import { githubAccess, type Installation } from '../../integrations/providers/githubApp';
import { jsonBody, readRetry, type RetryPolicy } from '../../integrations/providers/http';
import { github as githubApi, repoPath } from '../../integrations/providers/github';
import { linear as linearApi } from '../../integrations/providers/linear';
import { readSlackMessage, SlackAccountError, slackAccountProblem, slackConversationVisible } from '../../integrations/providers/slackAccount';
import { currentClaims, refreshAction } from '../../claims/lib/queue';
import type { messageLook } from '../../validators';
import { followUp } from './githubComments';

// ---------------------------------------------------------------------------------------------
// Reading a comment, for Undo's look first and for the record

type Reply = { status: number; body: Record<string, unknown> | null };
/** A reply: its status, and the JSON body when there is one. */
export async function result(request: Promise<Response>): Promise<Reply> {
  const response = await request;
  return { status: response.status, body: await jsonBody(response) as Record<string, unknown> | null };
}

/**
 * What a look found, as Undo says it:
 * - `ready`: it's there as Reno knew it;
 * - `gone`: already deleted or closed (`note` says which), proven by the connection still seeing where it was;
 * - `no_access`: the connection can't see it or its place any more, so Reno can't tell (`note`: how to fix it);
 * - `edited`: someone edited the comment after Reno last knew it, at `editedAt`; deleting removes that edit too;
 * - `unknown`: Reno can't go ahead (the provider didn't answer, or it found a reason not to); `note` says why.
 */
export type UndoLook = { state: 'ready' | 'gone' | 'no_access' | 'edited' | 'unknown'; note?: string; editedAt?: number };
/**
 * A look with what else it read: the provider's own id for the comment, its text now, and `stop` when the provider
 * refused the token or asked Reno to slow down (401, 403, 429), so a batch of looks stops there.
 */
export type Looked = {
  look: UndoLook; id?: string; text?: string; stop?: 'refused' | 'limited';
  /** For a review request: who is still asked to review, of those the agent asked. Only these are removed. */
  pending?: { users: string[]; teams: string[] };
};
/** What Reno knew about the message: when it was sent, and the agent's and Reno's own edits. */
type Known = Pick<Doc<'actions'>, 'refs' | 'at' | 'agentEdit' | 'commentEdit'>;

export const githubDown = 'GitHub didn’t respond, so nothing was changed. Try again.';
export const linearDown = 'Linear didn’t respond, so nothing was changed. Try again.';
export const cantSee = (provider: 'GitHub' | 'Linear', where: string, done: 'deleted' | 'changed' = 'deleted') =>
  `The ${provider} connection can’t see ${where} anymore, so nothing was ${done}. Reconnect ${provider}.`;
export const gone = (note = 'It was already deleted.'): UndoLook => ({ state: 'gone', note });

/** An edit someone made since Reno last knew the text counts only past this much clock difference. */
const editSlack = 60_000;
/** When Reno last knew the text: the capture, the agent's own edit, or an edit made in Reno. */
const knownAt = (item: Known) => Math.max(item.at, item.agentEdit?.at ?? 0, item.commentEdit?.at ?? 0);
const edited = (editedAt: number, time?: ReaderTime): UndoLook => ({
  state: 'edited', editedAt,
  note: `This comment was edited after the agent posted it (${clockTime(editedAt, time)}). Deleting it removes that edit too.`,
});

type LinearRead = { state: 'ok'; data: Record<string, unknown> } | { state: 'missing' | 'denied' | 'limited' | 'down' };
/** A Linear read that tells "not found" apart from "not allowed", "slow down" and "didn't answer". */
export async function linearRead(token: string, query: string, variables: Record<string, string>, retry: RetryPolicy = readRetry): Promise<LinearRead> {
  let reply: Reply;
  try { reply = await result(linearApi(token, query, variables, retry)); } catch { return { state: 'down' }; }
  if (reply.status === 401 || reply.status === 403) return { state: 'denied' };
  if (reply.status === 429) return { state: 'limited' };
  if (reply.status !== 200 && reply.status !== 400 || !reply.body) return { state: 'down' };
  const errors = Array.isArray(reply.body.errors) ? reply.body.errors as { message?: string; extensions?: { type?: string; code?: string } }[] : [];
  const said = errors.map((error) => `${error.message} ${error.extensions?.type ?? ''} ${error.extensions?.code ?? ''}`);
  if (said.some((text) => /ratelimited|rate limit/i.test(text))) return { state: 'limited' };
  if (said.some((text) => /forbidden|permission|not authorized|access/i.test(text))) return { state: 'denied' };
  if (said.some((text) => /not found|could not find|entity_not_found/i.test(text))) return { state: 'missing' };
  if (errors.length) return { state: 'down' };
  return { state: 'ok', data: (reply.body.data ?? {}) as Record<string, unknown> };
}
export const row = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : undefined;

/** GitHub said "not found": it's gone only if the connection still sees the repository. */
export async function githubMissing(token: string, repo: string): Promise<UndoLook> {
  const parent = await result(githubApi(`repos/${repoPath(repo)}`, { token, retry: readRetry }));
  if (parent.status === 200) return gone();
  if (parent.status === 401 || parent.status === 403 || parent.status === 404) return { state: 'no_access', note: cantSee('GitHub', repo) };
  return { state: 'unknown', note: githubDown };
}

export async function lookGithubComment(item: Known, kind: UndoKind, token: string, time?: ReaderTime): Promise<Looked> {
  const location = githubCommentLocation(item.refs.url)!;
  const route = kind === 'github_review_comment' ? 'pulls' : 'issues';
  const reply = await result(githubApi(`repos/${repoPath(location.repo)}/${route}/comments/${location.id}`, { token, retry: readRetry }));
  if (reply.status === 404) return { look: await githubMissing(token, location.repo) };
  // GitHub answers 403 for a token that can't see the comment and for a used-up rate limit: either way, stop asking.
  if (reply.status === 401 || reply.status === 403) return { look: { state: 'no_access', note: cantSee('GitHub', location.repo) }, stop: 'refused' };
  if (reply.status === 429) return { look: { state: 'unknown', note: githubDown }, stop: 'limited' };
  if (reply.status !== 200) return { look: { state: 'unknown', note: githubDown } };
  // The same comment in the same place, or Reno changes nothing.
  const found = githubCommentLocation(typeof reply.body?.html_url === 'string' ? reply.body.html_url : undefined);
  if (!found || found.id !== location.id || found.number !== location.number || found.repo.toLowerCase() !== location.repo.toLowerCase()) {
    return { look: { state: 'unknown', note: 'GitHub returned a different comment, so nothing was changed.' } };
  }
  const text = typeof reply.body?.body === 'string' ? reply.body.body : undefined;
  const created = Date.parse(String(reply.body?.created_at));
  const updated = Date.parse(String(reply.body?.updated_at));
  if (Number.isFinite(updated) && updated > (Number.isFinite(created) ? created : 0) + 1_000 && updated > knownAt(item) + editSlack) {
    return { look: edited(updated, time), text };
  }
  return { look: { state: 'ready' }, text };
}

/**
 * Linear said "not found": it's gone only if the connection still sees its issue, or else the issue's team (a deleted
 * issue takes its comments with it).
 */
export async function linearMissing(token: string, issue: string | undefined): Promise<UndoLook> {
  const key = issue && linearIssueKey.test(issue) ? issue.toUpperCase() : undefined;
  if (!key) return { state: 'unknown', note: 'Linear can’t find it, and Reno doesn’t know its issue, so it can’t tell whether it was deleted. Nothing was deleted.' };
  const parent = await linearRead(token, 'query RenoUndoParent($id: String!) { issue(id: $id) { id identifier } }', { id: key });
  if (parent.state === 'down' || parent.state === 'limited') return { state: 'unknown', note: linearDown };
  if (parent.state === 'ok' && String(row(parent.data.issue)?.identifier ?? '').toUpperCase() === key) return gone();
  const team = key.split('-')[0];
  const teams = await linearRead(token, 'query RenoUndoTeam($key: String!) { teams(filter: { key: { eq: $key } }) { nodes { id key } } }', { key: team });
  if (teams.state === 'down' || teams.state === 'limited') return { state: 'unknown', note: linearDown };
  const nodes = teams.state === 'ok' ? row(teams.data.teams)?.nodes : undefined;
  if (Array.isArray(nodes) && nodes.some((node) => String(row(node)?.key ?? '').toUpperCase() === team)) return gone();
  return { state: 'no_access', note: cantSee('Linear', key) };
}

export async function lookLinearComment(item: Known, token: string, time?: ReaderTime): Promise<Looked> {
  const location = linearCommentLocation(item.refs.url);
  // Its exact ID, from the capture or a link that carries one; else the link's short hash.
  const id = linearCommentId(item.refs.commentId) ?? linearCommentId(location?.id);
  const issue = location?.issue ?? item.refs.issue;
  const found = await linearRead(token, 'query RenoUndoComment($id: String, $hash: String) { comment(id: $id, hash: $hash) { id body editedAt issue { identifier } } }',
    id ? { id } : { hash: location?.id ?? '' });
  if (found.state === 'denied') return { look: { state: 'no_access', note: cantSee('Linear', issue ?? 'this comment') }, stop: 'refused' };
  if (found.state === 'limited') return { look: { state: 'unknown', note: linearDown }, stop: 'limited' };
  if (found.state === 'down') return { look: { state: 'unknown', note: linearDown } };
  const comment = found.state === 'ok' ? row(found.data.comment) : undefined;
  if (!comment || typeof comment.id !== 'string') return { look: await linearMissing(token, issue) };
  if (id && comment.id.toLowerCase() !== id.toLowerCase()) return { look: { state: 'unknown', note: 'Linear returned a different comment, so nothing was changed.' } };
  const text = typeof comment.body === 'string' ? comment.body : undefined;
  const editedAt = Date.parse(String(comment.editedAt ?? ''));
  if (Number.isFinite(editedAt) && editedAt > knownAt(item) + editSlack) return { look: edited(editedAt, time), id: comment.id, text };
  return { look: { state: 'ready' }, id: comment.id, text };
}

// ---------------------------------------------------------------------------------------------
// The message as it is now

export type MessageLook = Infer<typeof messageLook>;
/** One look at the message, and `stop` when its provider refused the token or asked Reno to slow down. */
export type LiveLook = { look: MessageLook; stop?: 'refused' | 'limited' };
/** The connection a message is read with. Slack: only your own account (its token and scopes), never the bot. */
export type LiveConnection = {
  encryptedToken: string; githubApp?: { installations: Installation[] };
  slackAccount?: { encryptedToken: string; scopes: string[] };
};
type Item = Pick<Doc<'actions'>, 'app' | 'type' | 'result' | 'refs' | 'at' | 'agentEdit' | 'commentEdit' | 'live' | 'undone'>;

const cantTell = (note: string, stop?: LiveLook['stop']): LiveLook => ({ look: { state: 'unknown', note }, ...(stop && { stop }) });
const notSure = (what: string) => `so Reno can’t tell whether this ${what} was edited or deleted`;

/** A comment look as the record keeps it. `provider`: its name, for the "can't tell" note. */
export function commentLook({ look, text, stop }: Looked, provider: string): LiveLook {
  switch (look.state) {
    case 'ready': return { look: { state: 'present' } };
    case 'edited': return { look: { state: 'edited', editedAt: look.editedAt!, ...(text !== undefined && { text }) } };
    case 'gone': return { look: { state: 'deleted' } };
    case 'no_access': return cantTell(`The ${provider} connection can’t see this comment any more, ${notSure('comment')}. Reconnect ${provider}.`, stop);
    case 'unknown': return cantTell(stop === 'limited' ? `${provider} is limiting requests right now, so Reno will look again later.`
      : `${provider} didn’t give a clear answer, ${notSure('comment')}.`, stop);
  }
}

/** History scopes that can read a conversation, by the first letter of its ID: a DM needs im:history. */
const slackReadScopes: Record<string, readonly string[]> = {
  C: ['channels:history', 'groups:history'], G: ['groups:history', 'mpim:history'], D: ['im:history'],
};
const slackScopeNote = (scopes: readonly string[]) =>
  `Your Slack user token can’t read this conversation. Add ${scopes.join(' or ')} under User Token Scopes in your Slack app, reinstall it, and paste the new user token in Integrations.`;

async function lookSlack(item: Item, target: SlackMessageTarget, account?: LiveConnection['slackAccount']): Promise<LiveLook> {
  // The bot never reads messages: only your own account can, with a history scope for that kind of conversation.
  if (!account) return cantTell(`Reno reads Slack messages only with your own Slack account. Add it in Settings → Integrations → Slack to see whether this message was edited or deleted.`);
  const needed = slackReadScopes[target.channel[0]] ?? [];
  // Slack named the token's scopes when it was added; without them, Slack's own answer says what's missing.
  if (account.scopes.length && needed.length && !needed.some((scope) => account.scopes.includes(scope))) return cantTell(slackScopeNote(needed));
  let token: string;
  try { token = await decrypt(account.encryptedToken); } catch { return cantTell('Reno couldn’t read your Slack user token. Paste it again in Integrations.'); }
  try {
    const message = await readSlackMessage(token, target);
    if (message.tombstone) return { look: { state: 'deleted' } };
    const editedAt = message.edited ? Math.round(Number(message.edited) * 1000) : Number.NaN;
    if (Number.isFinite(editedAt) && editedAt > knownAt(item) + editSlack) return { look: { state: 'edited', editedAt, text: message.text } };
    return { look: { state: 'present' } };
  } catch (error) {
    if (!(error instanceof SlackAccountError)) return cantTell(`Slack didn’t respond, ${notSure('message')}.`);
    switch (error.code) {
      // Slack listed the thread without the message: it's gone, and the conversation is in sight.
      case 'message_not_found': return { look: { state: 'deleted' } };
      // No such message or thread: gone only while your account still sees the conversation.
      case 'thread_not_found':
        return await slackConversationVisible(token, target.channel) ? { look: { state: 'deleted' } }
          : cantTell(`Your Slack account can’t see that conversation, ${notSure('message')}.`);
      case 'missing_scope': return cantTell(slackScopeNote(error.needed ? [error.needed] : needed));
      case 'channel_not_found':
      case 'not_in_channel': return cantTell(`Your Slack account can’t see that conversation, ${notSure('message')}.`);
      case 'ratelimited': return cantTell('Slack is limiting requests right now, so Reno will look again later.', 'limited');
      case 'invalid_auth':
      case 'not_authed':
      case 'token_revoked':
      case 'token_expired':
      case 'account_inactive': return cantTell(slackAccountProblem(error, 'read'), 'refused');
      default: return cantTell(`Slack didn’t give a clear answer, ${notSure('message')}.`);
    }
  }
}

/**
 * Looks once at the message the agent sent: a GitHub or Linear comment, or a Slack message. Never throws: whatever
 * Reno can't see comes back as `unknown`, with why.
 */
export async function lookAtMessage(item: Item, connection: LiveConnection | null): Promise<LiveLook> {
  const target = editableComment(item);
  if (!target) return cantTell('Reno doesn’t know exactly which message this is, so it can’t look at it.');
  if (target.app === 'slack') return lookSlack(item, target, connection?.slackAccount);
  const name = providerNames[target.app];
  if (!connection) return cantTell(`Connect ${name} in this workspace to see whether this comment was edited or deleted.`);
  let token: string;
  try { token = target.app === 'github' ? await githubAccess(connection, target.repo, 'read') : await decrypt(connection.encryptedToken); }
  catch (error) { return cantTell(error instanceof ConvexError && typeof error.data === 'string' ? error.data : `Reconnect ${name} to see whether this comment was edited or deleted.`); }
  try {
    const looked = target.app === 'github'
      ? await lookGithubComment(item, target.kind === 'review' ? 'github_review_comment' : 'github_comment', token)
      : await lookLinearComment(item, token);
    return commentLook(looked, name);
  } catch {
    return cantTell(`${name} didn’t respond, ${notSure('comment')}.`);
  }
}

// ---------------------------------------------------------------------------------------------
// Recording it

export type Recorded = { live: LiveState | null; resolved: string[] };

function nextLive(before: LiveState | undefined, look: MessageLook, at: number, by: 'reno' | 'someone'): LiveState {
  // A deleted message doesn't come back: the agent's own delete, Undo's, or one Reno saw, stays as it is.
  if (before?.state === 'deleted') return before;
  switch (look.state) {
    case 'deleted': return { state: 'deleted', by, at, checkedAt: at };
    case 'edited': return { state: 'edited', by: 'someone', at: look.editedAt, checkedAt: at };
    case 'present': return { state: 'present', at, checkedAt: at };
    // Can't tell now: an edit Reno saw earlier still happened, so it's kept.
    case 'unknown': return before?.state === 'edited' ? before : { state: 'unknown', at, checkedAt: at, note: look.note };
  }
}

/** Every form of a text a quote could be found in: as it is, with secrets hidden as Reno stores them, and Slack's as people read it. */
function textForms(item: Pick<Doc<'actions'>, 'app' | 'slackNames'>, text: string | undefined) {
  if (text === undefined) return [];
  const forms = item.app === 'slack' ? [text, slackTextForEditing(text, item.slackNames?.people ?? [])] : [text];
  return forms.flatMap((form) => [form, redact(form)]);
}

/**
 * Records what a look found on the item, and what follows from it:
 * - deleted (by someone): the claims that didn't match need no attention any more (`message_gone`), so the item leaves
 *   Needs attention, and Undo and Edit are off;
 * - edited by someone: a claim that didn't match and isn't in the text now was fixed in that edit (`fixed_in_edit`,
 *   since the edit). No AI reads it again, and the record's own text is never replaced.
 * `by`: who deleted it, when Reno knows (Undo). `watched`: a scheduled look, which moves the item to its next one.
 */
export async function recordLive(
  ctx: MutationCtx, item: Doc<'actions'>, look: MessageLook, checkedAt: number, options: { by?: 'reno' | 'someone'; watched?: boolean } = {},
): Promise<Recorded> {
  const before = item.live;
  const knownText = item.commentEdit?.body ?? item.content;
  // "Edited" by the provider's clock, with the very text Reno knows: nobody changed what it says (GitHub moves
  // `updated_at` for more than the text).
  const unchanged = look.state === 'edited' && look.text !== undefined && knownText !== undefined
    && [redact(look.text), redact(look.text).slice(0, 5000)].includes(knownText);
  const live = nextLive(before, unchanged ? { state: 'present' } : look, checkedAt, options.by ?? 'someone');
  const deleted = live.state === 'deleted';
  await ctx.db.patch('actions', item._id, {
    ...(live !== before && { live }),
    ...((options.watched || deleted) && { liveWatch: deleted ? undefined : nextLiveLook(item.at, checkedAt) }),
  });
  // Reno's own delete (Undo) already took the item out of Needs attention and is reported where it was made, so its
  // claims stay as they were: resolving them would post a second "Update" in Reno's alert thread.
  if (before?.state === 'deleted' || deleted && live.by === 'reno') return { live, resolved: [] };
  const editedText = look.state === 'edited' && live.state === 'edited' ? look.text : undefined;
  if (!deleted && editedText === undefined) return { live, resolved: [] };
  const known = textForms(item, knownText);
  const now = textForms(item, editedText);
  const resolved: string[] = [];
  for (const claim of await currentClaims(ctx, item.userId, item.id).take(50)) {
    if (claim.workspaceId !== item.workspaceId || !claimAlarm(claim.state)) continue;
    if (claimResolution({ state: claim.state, checks: claim.checks as ClaimCheck[], resolved: claim.resolved })) continue;
    const resolution: ClaimResolution | undefined = deleted
      ? { at: checkedAt, reason: 'message_gone', since: checkedAt, ...(live.by === 'someone' && { by: 'someone' as const }) }
      : editRemoved(claim.quote, known, now) ? { at: checkedAt, reason: 'fixed_in_edit', since: live.at, by: 'someone' } : undefined;
    if (!resolution) continue;
    await ctx.db.patch('statements', claim._id, { resolved: resolution });
    resolved.push(claim.id);
  }
  if (resolved.length) await refreshAction(ctx, item, await loadSettings(ctx, { userId: item.userId, workspaceId: item.workspaceId }));
  return { live, resolved };
}

/** The connection the item's message is read with, as `lookAtMessage` takes it. */
export async function liveConnection(ctx: QueryCtx, item: Pick<Doc<'actions'>, 'userId' | 'workspaceId' | 'app'>): Promise<LiveConnection | null> {
  const provider = item.app === 'github' || item.app === 'linear' || item.app === 'slack' ? item.app : undefined;
  if (!provider) return null;
  const connection = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
    q.eq('userId', item.userId).eq('workspaceId', item.workspaceId).eq('provider', provider)).unique();
  if (!connection) return null;
  const account = connection.slackAccount;
  return {
    encryptedToken: connection.encryptedToken, githubApp: connection.githubApp,
    ...(account && { slackAccount: { encryptedToken: account.encryptedToken, scopes: account.scopes } }),
  };
}

/**
 * Looks at the item's message now and records it: when you open the item (`within`: not again if Reno looked that
 * recently) and right before acting on it. Null when the item isn't yours in this workspace.
 */
export async function lookLive(ctx: ActionCtx, scope: { userId: string; workspaceId?: Id<'workspaces'> }, actionId: string, within = 0): Promise<Recorded | null> {
  const data: { item: Doc<'actions'>; connection: LiveConnection | null } | null = await ctx.runQuery(internal.inbox.comments.liveContext, { ...scope, actionId });
  if (!data) return null;
  const { item, connection } = data;
  if (!editableComment(item) || item.live?.state === 'deleted' || (item.live?.checkedAt ?? 0) > Date.now() - within) {
    return { live: item.live ?? null, resolved: [] };
  }
  const { look } = await lookAtMessage(item, connection);
  return ctx.runMutation(internal.inbox.comments.saveLive, { ...scope, actionId, look, checkedAt: Date.now() });
}

// ---------------------------------------------------------------------------------------------
// When Reno looks on its own

const minute = 60_000;
const hour = 60 * minute;
/** Looks at a message in Needs attention: an hour, six hours and a day after the agent sent it. */
export const liveLookOffsets = [hour, 6 * hour, 24 * hour] as const;
/** Scheduled looks never reach further back than this: the last one, and an hour to catch up. Retention is longer. */
export const liveWindow = 25 * hour;
/** Opening an item looks at most this often. */
export const liveThrottle = 5 * minute;
/** How long a scheduled look holds the item: one that didn't finish, or was told to slow down, comes back after it. */
export const liveLease = 15 * minute;
/** Each run looks at this many messages at most, and at most `livePerConnection` with one connection. */
export const liveBatch = 20;
export const livePerConnection = 5;
/** Rows a run reads to find them. */
export const liveScan = 100;

/** The next scheduled look after `after`, if one is left. */
export const nextLiveLook = (at: number, after: number) => liveLookOffsets.map((offset) => at + offset).find((time) => time > after);

/** When the first look is due, for a message Reno can look at (or a GitHub comment whose link it will find). Set at capture. */
export const firstLiveLook = (item: Parameters<typeof editableComment>[0] & Parameters<typeof followUp>[0] & { at: number }) =>
  editableComment(item) || followUp(item) ? item.at + liveLookOffsets[0] : undefined;

/** In Needs attention, as the inbox lists it (inbox/items.ts). */
const inNeedsAttention = (item: Doc<'actions'>) => !item.reviewed && !item.snoozed && (failureStands(item) || postedSecret(item) || repeatStands(item) ||
  (item.sentryOutcome?.events ?? 0) > 0 || item.reviewRequested === true || item.claimAttention === true || item.workflowFlag !== undefined
  || item.manualFlag !== undefined);

/**
 * What a scheduled look does with an item that came due: look now, or move on to `next` (none: stop watching). It looks
 * only while the item is in Needs attention, inside the window, and when nobody looked since that look came due.
 */
export function liveWatchPlan(item: Doc<'actions'>, now: number): { look: true } | { look: false; next?: number } {
  if (item.at < now - liveWindow || item.undone || item.live?.state === 'deleted' || !editableComment(item) && !followUp(item)) return { look: false };
  const next = { look: false as const, next: nextLiveLook(item.at, now) };
  const due = liveLookOffsets.map((offset) => item.at + offset).filter((time) => time <= now).at(-1);
  if (due === undefined || (item.live?.checkedAt ?? 0) >= due) return next;
  if (!inNeedsAttention(item) || !editableComment(item)) return next;
  return { look: true };
}
