import { z } from 'zod';
import { ConvexError, v } from 'convex/values';
import { action, internalAction, type ActionCtx } from './_generated/server';
import type { Id } from './_generated/dataModel';
import { internal } from './_generated/api';
import { decrypt, encrypt, requireUser } from './lib';
import { provider, sentryConnection, workspaceId } from './validators';
import { probeSentry } from './sentry';
import { findGithubComment, locatable } from './locate';
import { githubAccess, readInstallation } from './githubApp';
import { commentOperation, providerNames, redact, slackUserId, type CommentSource, type Provider, type SentryConnection,
  type SlackChannel, type SlackChannelPage, type SlackDestination, type SlackDirectoryPage, type SlackMember } from '../packages/core/index';
import { githubCommentLocation, linearCommentId, linearCommentLocation, linearReviewComment } from '../packages/core/comments';
import { sentryOrganization } from '../packages/core/sentry';

class SourceError extends Error {
  constructor(readonly status: number, readonly retryAfter: string | null) { super('Provider request failed'); }
}

async function json(url: string, token: string, init?: RequestInit, rawToken = false): Promise<unknown> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...init, redirect: 'error',
        headers: { Authorization: rawToken ? token : `Bearer ${token}`, Accept: 'application/json', ...init?.headers },
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new SourceError(response.status, response.headers.get('Retry-After'));
      return await response.json();
    } catch (error) {
      if ((error instanceof SourceError && error.status < 500) || attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
    }
  }
  throw new Error('Provider request failed');
}

const github = (path: string, token: string) => json(`https://api.github.com/${path}`, token);
const slack = (method: string, token: string, fields: Record<string, string> = {}) =>
  json(`https://slack.com/api/${method}`, token, {
    method: 'POST', body: new URLSearchParams(fields),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
const slackRead = (method: string, token: string, fields: Record<string, string>) =>
  json(`https://slack.com/api/${method}?${new URLSearchParams(fields)}`, token);
const linear = (query: string, token: string, variables: Record<string, string> = {}) =>
  json('https://api.linear.app/graphql', token, {
    method: 'POST', body: JSON.stringify({ query, variables }), headers: { 'Content-Type': 'application/json' },
  }, token.startsWith('lin_api_'));
const vercel = (path: string, token: string) => json(`https://api.vercel.com/${path}`, token);

// Scopes that let a token change repositories. Reno reads, and writes only for Undo and corrections.
const writeScopes = /^(?:repo|public_repo|workflow|delete_repo|write:.+|admin:.+)$/;

/** A plain warning when a personal token can do more than Reno needs. Classic and OAuth tokens report their scopes. */
export async function githubTokenWarning(token: string) {
  try {
    const response = await fetch('https://api.github.com/user', {
      redirect: 'error', signal: AbortSignal.timeout(8000), headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
    const header = response.headers.get('x-oauth-scopes');
    if (header === null) return 'Reno can’t see this token’s permissions. Make sure it is read-only, or install the GitHub App instead.';
    const scopes = header.split(',').map((scope) => scope.trim()).filter(Boolean);
    const risky = scopes.filter((scope) => writeScopes.test(scope));
    return risky.length ? `This token can change every repository it can reach (${risky.join(', ')}). Reno only reads, and writes only for Undo. Install the GitHub App instead.` : undefined;
  } catch { return undefined; }
}

async function probe(provider: Provider, token: string, project?: string, team?: string, sentry?: SentryConnection) {
  switch (provider) {
    case 'github': z.object({ login: z.string() }).parse(await github('user', token)); break;
    case 'slack': return z.object({ ok: z.literal(true), team_id: z.string().optional() }).parse(await slack('auth.test', token)).team_id;
    case 'linear': z.object({ data: z.object({ viewer: z.object({ id: z.string() }) }) }).parse(await linear('{ viewer { id } }', token)); break;
    case 'vercel': z.object({ id: z.string() }).parse(await vercel(`v9/projects/${encodeURIComponent(project ?? '')}${team ? `?teamId=${encodeURIComponent(team)}` : ''}`, token)); break;
    case 'sentry':
      if (!sentry) throw new Error('Sentry organization is required');
      await probeSentry(sentry, token);
      break;
  }
}

export const connect = action({
  args: { provider, token: v.string(), project: v.optional(v.string()), team: v.optional(v.string()), sentry: v.optional(sentryConnection), workspaceId },
  handler: async (ctx, args): Promise<void> => {
    const userId = await requireUser(ctx);
    await ctx.runQuery(internal.workspace.validateScope, { userId, workspaceId: args.workspaceId });
    const token = args.token.trim();
    const project = args.project?.trim() || undefined;
    const team = args.team?.trim() || undefined;
    const sentry = args.provider === 'sentry' && args.sentry ? { ...args.sentry, organization: args.sentry.organization.trim().toLowerCase() } : undefined;
    if (token.length < 10 || token.length > 2048 || /\s/.test(token)) throw new ConvexError('Enter a valid access token.');
    if (args.provider === 'vercel' && !project) throw new ConvexError('Enter a Vercel project name or ID.');
    if (args.provider === 'sentry' && (!sentry || !sentryOrganization.test(sentry.organization))) throw new ConvexError('Enter a valid Sentry organization slug.');
    if ([project, team].some((value) => value && !/^[a-zA-Z0-9_-]{1,100}$/.test(value))) throw new ConvexError('Enter a valid project or team ID.');
    let slackTeam: string | undefined;
    try { slackTeam = await probe(args.provider, token, project, team, sentry); }
    catch {
      throw new ConvexError(`Reno couldn’t connect to ${providerNames[args.provider]}. Check the token and its permissions.`);
    }
    const warning = args.provider === 'github' ? await githubTokenWarning(token) : undefined;
    await ctx.runMutation(internal.workspace.saveConnection, {
      userId, workspaceId: args.workspaceId, provider: args.provider, encryptedToken: await encrypt(token), project, sentry,
      team: args.provider === 'slack' ? slackTeam : team, warning,
    });
  },
});

const githubComment = z.object({ body: z.string(), html_url: z.string(), user: z.object({ login: z.string() }).nullish() });
const linearComment = z.object({ data: z.object({ comment: z.object({
  id: z.string(), body: z.string(), url: z.string(), user: z.object({ name: z.string() }).nullish(),
  issue: z.object({ id: z.string(), identifier: z.string() }).nullish(),
}) }) });
const boundedText = (value?: string) => value === undefined ? undefined : redact(value).slice(0, 100);

export const loadComment = action({
  args: { id: v.string(), workspaceId },
  handler: async (ctx, { id, workspaceId }): Promise<CommentSource> => {
    const userId = await requireUser(ctx);
    const detail = await ctx.runQuery(internal.workspace.itemForUser, { userId, id, workspaceId });
    const item = detail?.item;
    const operation = item && commentOperation(item);
    if (!item || item.result !== 'ok' || operation !== 'post' && operation !== 'edit' ||
        item.app !== 'github' && item.app !== 'linear') throw new ConvexError('A posted comment is required.');
    if (linearReviewComment(item)) throw new ConvexError('Linear doesn’t let apps read review comments. The captured text is what was posted.');

    const githubTarget = item.app === 'github' ? githubCommentLocation(item.refs.url) : undefined;
    const linearTarget = item.app === 'linear' ? linearCommentLocation(item.refs.url) : undefined;
    const linearId = linearCommentId(item.refs.commentId) ?? linearCommentId(linearTarget?.id);
    const linearHash = linearTarget?.id;
    // No link was captured: find the comment on GitHub by author, time and pull request, and keep it on the action.
    if (item.app === 'github' && !githubTarget?.id && locatable(item)) {
      const connection = await ctx.runQuery(internal.workspace.getConnection, { userId, workspaceId, provider: 'github' });
      if (!connection) throw new ConvexError('Connect GitHub in this workspace to find the comment.');
      const found = await findGithubComment(await githubAccess(connection, locatable(item)!.repo, 'read'), item);
      if (found === 'ambiguous') throw new ConvexError('More than one comment from your account was posted there at that time, so Reno won’t guess which one.');
      if (found === 'none') throw new ConvexError('Reno couldn’t find a comment from your account on GitHub from that time. It may have been deleted.');
      await ctx.runMutation(internal.locate.save, { userId, workspaceId, actionId: item.id, ...found });
      return { body: found.body ?? '', url: found.url, author: found.author };
    }
    if (item.app === 'github' ? !githubTarget?.id : !linearId && !linearHash) throw new ConvexError('Reno needs an exact comment reference.');

    const connection = await ctx.runQuery(internal.workspace.getConnection, { userId, workspaceId, provider: item.app });
    if (!connection) throw new ConvexError(`Connect ${providerNames[item.app]} in this workspace to load the comment.`);
    try {
      const token = githubTarget?.id ? await githubAccess(connection, githubTarget.repo, 'read') : await decrypt(connection.encryptedToken);
      if (githubTarget?.id) {
        const route = githubTarget.kind === 'review' ? 'pulls' : 'issues';
        const row = githubComment.parse(await github(`repos/${githubTarget.repo}/${route}/comments/${githubTarget.id}`, token));
        const location = githubCommentLocation(row.html_url);
        if (location?.id !== githubTarget.id || location.kind !== githubTarget.kind || location.number !== githubTarget.number ||
            location.repo.toLowerCase() !== githubTarget.repo.toLowerCase()) throw new Error('Comment reference changed');
        const body = redact(row.body).slice(0, 5000);
        // Keep what was loaded, so the text, its claims and Undo stay without loading again.
        if (!item.content && location.id) {
          await ctx.runMutation(internal.locate.save, { userId, workspaceId, actionId: item.id, url: location.url, commentId: location.id, body, author: boundedText(row.user?.login) ?? '' });
        }
        return { body, url: location.url, author: boundedText(row.user?.login) };
      }
      const statement = `query RenoComment($id: String, $hash: String) {
        comment(id: $id, hash: $hash) { id body url user { name } issue { id identifier } }
      }`;
      const { data: { comment: row } } = linearComment.parse(await linear(statement, token, linearId ? { id: linearId } : { hash: linearHash ?? '' }));
      const location = linearCommentLocation(row.url);
      const expectedIssue = linearTarget?.issue ?? item.refs.issue?.toUpperCase();
      if ((linearId && row.id.toLowerCase() !== linearId.toLowerCase()) ||
          (!linearId && (!location?.id || location.id.toLowerCase() !== linearHash?.toLowerCase())) ||
          (expectedIssue && ![row.issue?.identifier.toUpperCase(), row.issue?.id.toUpperCase()].includes(expectedIssue))) {
        throw new Error('Comment reference changed');
      }
      const body = redact(row.body).slice(0, 5000);
      const author = boundedText(row.user?.name);
      const url = location?.id ? location.url : undefined;
      if (!item.content && body && url) {
        await ctx.runMutation(internal.locate.save, { userId, workspaceId, actionId: item.id, url, commentId: row.id, body, author: author ?? '' });
      }
      return { body, url, author, destination: boundedText(row.issue?.identifier) };
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      if (error instanceof SourceError && (error.status === 401 || error.status === 403 || error.status === 404)) {
        throw new ConvexError(`The connected ${providerNames[item.app]} account couldn’t open this comment.`);
      }
      throw new ConvexError(`Reno couldn’t load this comment from ${providerNames[item.app]}.`);
    }
  },
});

const memberId = /^[UW][A-Z0-9]{5,}$/;
const slackMember = z.object({
  id: z.string(), name: z.string().nullish(), real_name: z.string().nullish(), deleted: z.boolean().optional(),
  is_bot: z.boolean().optional(), is_app_user: z.boolean().optional(),
  profile: z.object({ display_name: z.string().nullish(), real_name: z.string().nullish() }).nullish(),
});
function directoryMember(row: z.infer<typeof slackMember>): SlackMember | undefined {
  if (row.deleted || row.is_bot || row.is_app_user || row.id === 'USLACKBOT' || !memberId.test(row.id)) return;
  const handle = row.name?.trim().slice(0, 100) || undefined;
  const name = [row.profile?.display_name, row.profile?.real_name, row.real_name, handle]
    .map((value) => value?.trim()).find(Boolean)?.slice(0, 100);
  return { id: row.id, name: name ?? 'Slack member', handle };
}
const slackUserResponse = z.object({ ok: z.boolean(), error: z.string().optional(), user: slackMember.optional() });
const slackDirectoryResponse = z.object({
  ok: z.boolean(), error: z.string().optional(), members: z.array(slackMember).optional(),
  response_metadata: z.object({ next_cursor: z.string().optional() }).optional(),
});

export const slackMembers = action({
  args: { workspaceId, cursor: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, cursor }): Promise<SlackDirectoryPage> => {
    const userId = await requireUser(ctx);
    const { connection, email } = await ctx.runQuery(internal.workspace.slackDirectoryAccess, { userId, workspaceId });
    if (cursor && cursor.length > 512) throw new ConvexError('Invalid Slack directory page.');
    const token = await decrypt(connection.encryptedToken);
    const matching = email && !cursor ? slackRead('users.lookupByEmail', token, { email }).then((raw) => {
      const result = slackUserResponse.safeParse(raw);
      if (result.success && result.data.ok && result.data.user) return directoryMember(result.data.user);
    }).catch(() => undefined) : undefined;
    const [raw, me] = await Promise.all([
      slackRead('users.list', token, { limit: '200', ...(cursor && { cursor }) }).catch(() => null), matching,
    ]);
    const result = slackDirectoryResponse.safeParse(raw);
    if (!result.success || !result.data.ok || !result.data.members) {
      throw new ConvexError(result.success && result.data.error === 'missing_scope'
        ? 'Allow users:read on the Slack token, then reconnect Slack.' : 'Reno couldn’t load Slack members. Try again or check the connection.');
    }
    const members = result.data.members.flatMap((row) => directoryMember(row) ?? []);
    return { members, me, nextCursor: result.data.response_metadata?.next_cursor ?? '' };
  },
});

export const selectSlackRecipient = action({
  args: { workspaceId, memberId: v.string() },
  handler: async (ctx, { workspaceId, memberId: id }): Promise<void> => {
    const userId = await requireUser(ctx);
    const { connection } = await ctx.runQuery(internal.workspace.slackDirectoryAccess, { userId, workspaceId });
    let recipient: SlackMember | undefined;
    if (id) {
      if (!memberId.test(id) || id.length > 30) throw new ConvexError('Choose an active Slack member.');
      const token = await decrypt(connection.encryptedToken);
      const raw = await slackRead('users.info', token, { user: id }).catch(() => null);
      const result = slackUserResponse.safeParse(raw);
      if (result.success && result.data.ok && result.data.user?.id === id) recipient = directoryMember(result.data.user);
      if (!recipient) throw new ConvexError('Reno couldn’t confirm this Slack member. Check the connection or choose another recipient.');
    }
    await ctx.runMutation(internal.workspace.saveSlackRecipient, {
      connectionId: connection._id, encryptedToken: connection.encryptedToken, memberId: id, name: recipient?.name,
    });
  },
});

const channelId = /^[CG][A-Z0-9]{5,29}$/;
const slackConversation = z.object({
  id: z.string(), name: z.string().optional(), is_member: z.boolean().optional(), is_private: z.boolean().optional(),
  is_archived: z.boolean().optional(), is_read_only: z.boolean().optional(), is_frozen: z.boolean().optional(),
  is_thread_only: z.boolean().optional(), is_im: z.boolean().optional(), is_mpim: z.boolean().optional(), user: z.string().optional(),
});
const slackChannelsResponse = z.object({
  ok: z.boolean(), error: z.string().optional(), channels: z.array(slackConversation).optional(),
  response_metadata: z.object({ next_cursor: z.string().optional() }).optional(),
});
const slackChannelResponse = z.object({ ok: z.boolean(), error: z.string().optional(), channel: slackConversation.optional() });

function availableChannel(row: z.infer<typeof slackConversation>): SlackChannel | undefined {
  const name = row.name?.trim().slice(0, 100);
  if (!name || !channelId.test(row.id) || !row.is_member || row.is_archived || row.is_read_only || row.is_frozen ||
      row.is_thread_only || row.is_im || row.is_mpim) return;
  return { id: row.id, name, private: row.is_private ?? false };
}

function channelError(code?: string) {
  if (code === 'missing_scope' || code === 'invalid_types') {
    return 'Add channels:read for public channels or groups:read for private channels under Bot Token Scopes. Reinstall the Slack app, then use its bot token in Reno.';
  }
  return 'Reno couldn’t access this Slack channel. Invite the Slack app to the channel and check the connection.';
}

export const slackChannels = action({
  args: { workspaceId, cursor: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, cursor }): Promise<SlackChannelPage> => {
    const userId = await requireUser(ctx);
    const { connection } = await ctx.runQuery(internal.workspace.slackDirectoryAccess, { userId, workspaceId });
    if (cursor && cursor.length > 512) throw new ConvexError('Invalid Slack channel page.');
    const token = await decrypt(connection.encryptedToken);
    const raw = await slackRead('conversations.list', token, {
      limit: '200', exclude_archived: 'true', types: 'public_channel,private_channel',
      ...(connection.team && { team_id: connection.team }), ...(cursor && { cursor }),
    }).catch(() => null);
    const result = slackChannelsResponse.safeParse(raw);
    if (!result.success || !result.data.ok || !result.data.channels) {
      throw new ConvexError(channelError(result.success ? result.data.error : undefined));
    }
    return { channels: result.data.channels.flatMap((row) => availableChannel(row) ?? []),
      nextCursor: result.data.response_metadata?.next_cursor ?? '' };
  },
});

export const selectSlackChannel = action({
  args: { workspaceId, channelId: v.string() },
  handler: async (ctx, { workspaceId, channelId: id }): Promise<void> => {
    const userId = await requireUser(ctx);
    const { connection } = await ctx.runQuery(internal.workspace.slackDirectoryAccess, { userId, workspaceId });
    if (!channelId.test(id)) throw new ConvexError('Choose an available Slack channel.');
    const token = await decrypt(connection.encryptedToken);
    const raw = await slackRead('conversations.info', token, { channel: id }).catch(() => null);
    const result = slackChannelResponse.safeParse(raw);
    const channel = result.success && result.data.ok && result.data.channel?.id === id ? availableChannel(result.data.channel) : undefined;
    if (!channel) throw new ConvexError(channelError(result.success ? result.data.error : undefined));
    await ctx.runMutation(internal.workspace.saveSlackRecipient, {
      connectionId: connection._id, encryptedToken: connection.encryptedToken, memberId: '', channel,
    });
  },
});

export const checkStale = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const connections = await ctx.runQuery(internal.workspace.staleConnections, { now: Date.now() });
    for (let offset = 0; offset < connections.length; offset += 5) {
      await Promise.all(connections.slice(offset, offset + 5).map(async (connection) => {
        let error: string | undefined;
        let warning: string | null | undefined;
        if (connection.githubApp) {
          // App connections: each installation must still exist on GitHub.
          try {
            for (const row of connection.githubApp.installations) {
              if (!await readInstallation(row.id)) { error = `The Reno GitHub App was uninstalled from ${row.account}. Install it again from Integrations.`; break; }
            }
          } catch { error = 'Reno couldn’t reach GitHub to check the app installation.'; }
        } else {
          try {
            const token = await decrypt(connection.encryptedToken);
            await probe(connection.provider, token, connection.project, connection.team, connection.sentry);
            // Personal GitHub tokens are re-checked for more access than Reno needs.
            if (connection.provider === 'github') warning = await githubTokenWarning(token) ?? null;
          } catch { error = `Reno couldn’t verify the ${providerNames[connection.provider]} connection. Check the token and permissions.`; }
        }
        await ctx.runMutation(internal.workspace.connectionStatus, { id: connection._id, encryptedToken: connection.encryptedToken, error, warning });
      }));
    }
  },
});

type SlackNameLookup = { channel?: string; error?: string };

async function readSlackMember(token: string, id: string) {
  const result = slackUserResponse.safeParse(await slackRead('users.info', token, { user: id }).catch(() => null));
  return {
    member: result.success && result.data.ok && result.data.user?.id === id ? directoryMember(result.data.user) : undefined,
    code: result.success ? result.data.error : undefined,
  };
}

async function readSlackDmRecipient(token: string, userId: string): Promise<SlackNameLookup> {
  const { member, code } = await readSlackMember(token, userId);
  if (member) return { channel: `DM with ${member.name}` };
  if (code === 'missing_scope') return { error: 'Allow users:read on the Slack app, then reinstall it.' };
  if (code === 'invalid_auth' || code === 'token_revoked') return { error: 'Slack rejected this token. Replace it in Settings → Integrations → Slack.' };
  return { error: 'The Slack app couldn’t look up this DM recipient. Check that it’s installed in the same Slack workspace.' };
}

async function readSlackDestination(token: string, id?: string): Promise<SlackNameLookup> {
  if (!id) return {};
  if (slackUserId.test(id)) return readSlackDmRecipient(token, id);
  const result = slackChannelResponse.safeParse(await slackRead('conversations.info', token, { channel: id }).catch(() => null));
  const row = result.success && result.data.ok ? result.data.channel : undefined;
  if (row?.is_im && row.user) return readSlackDmRecipient(token, row.user);
  if (row?.name) return { channel: `#${row.name.slice(0, 80)}` };
  switch (result.success ? result.data.error : undefined) {
    case 'missing_scope':
      return { error: id.startsWith('D') ? 'Allow im:read and users:read on the Slack app, then reinstall it.'
        : 'Allow channels:read for public channels or groups:read for private channels, then reinstall the Slack app.' };
    case 'channel_not_found':
    case 'access_denied':
    case 'not_in_channel':
      return { error: id.startsWith('D') ? 'The connected Slack app can’t see this direct message.'
        : 'The connected Slack app can’t see this channel. Check that the app is in the same Slack workspace and invite it if the channel is private.' };
    case 'invalid_auth':
    case 'token_revoked':
      return { error: 'Slack rejected this token. Replace it in Settings → Integrations → Slack.' };
    default:
      return { error: 'Reno couldn’t look up this conversation in Slack.' };
  }
}

const slackLookupScope = { workspaceId, actionId: v.string() };

async function lookupSlackNames(ctx: ActionCtx, scope: { userId: string; workspaceId?: Id<'workspaces'>; actionId: string }): Promise<SlackNameLookup> {
  const item = await ctx.runQuery(internal.workspace.slackNameTarget, scope);
  if (!item) return {};
  const { userId, workspaceId } = scope;
  const connection = await ctx.runQuery(internal.workspace.getConnection, { userId, workspaceId, provider: 'slack' });
  if (!connection) return { error: 'Connect Slack in this Reno workspace to look up the channel.' };
  let token: string;
  try { token = await decrypt(connection.encryptedToken); }
  catch { return { error: 'Reno couldn’t read the Slack token. Replace it in Settings → Integrations → Slack.' }; }
  const [found, people] = await Promise.all([
    readSlackDestination(token, item.channel),
    Promise.all(item.mentions.map((id) => readSlackMember(token, id))),
  ]);
  const names = people.flatMap(({ member }) => member ? [{ id: member.id, name: member.name }] : []);
  if (found.channel || names.length) {
    const saved = await ctx.runMutation(internal.workspace.saveSlackNames, {
      ...scope, connectionId: connection._id, encryptedToken: connection.encryptedToken, channel: found.channel, people: names,
    });
    if (!saved) return { error: 'The Slack connection changed. Try the lookup again.' };
  }
  return found;
}

export const resolveSlackNames = internalAction({
  args: { ...slackLookupScope, userId: v.string() },
  handler: async (ctx, scope): Promise<void> => { await lookupSlackNames(ctx, scope); },
});

export const loadSlackNames = action({
  args: slackLookupScope,
  handler: async (ctx, args): Promise<SlackNameLookup> => {
    const userId = await requireUser(ctx);
    await ctx.runQuery(internal.workspace.validateScope, { userId, workspaceId: args.workspaceId });
    return lookupSlackNames(ctx, { ...args, userId });
  },
});

export class SlackRateLimit extends Error {
  readonly delay: number;

  constructor(retryAfter: string | null) {
    super('Slack rate limited the notification');
    const seconds = Number(retryAfter);
    this.delay = Number.isFinite(seconds) && seconds > 0 ? seconds * 1_000 : 1_000;
  }
}

async function slackNotificationChannel(token: string, destination: SlackDestination) {
  if (destination.kind === 'channel') return destination.id;
  const open = z.object({ ok: z.literal(true), channel: z.object({ id: z.string() }) });
  try {
    const conversation = open.parse(await slack('conversations.open', token, { users: destination.id }));
    return conversation.channel.id;
  } catch (error) {
    if (error instanceof SourceError && error.status === 429) throw new SlackRateLimit(error.retryAfter);
    throw error;
  }
}

/** Sends a notification and returns where it landed, so later updates can reply in its thread. */
export async function sendSlack(token: string, destination: SlackDestination, text: string, url?: string, thread?: { channel: string; ts: string }) {
  const channel = thread?.channel ?? await slackNotificationChannel(token, destination);
  const blocks: unknown[] = [{ type: 'section', text: { type: 'plain_text', text: text.slice(0, 2800) } }];
  if (url) blocks.push({ type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Open in Reno' }, url }] });
  // A timed-out write may still have reached Slack, so don't retry the send.
  const response = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST', redirect: 'error', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel, text, blocks, mrkdwn: false, unfurl_links: false, unfurl_media: false, ...(thread && { thread_ts: thread.ts }) }),
    signal: AbortSignal.timeout(8000),
  });
  if (response.status === 429) throw new SlackRateLimit(response.headers.get('Retry-After'));
  if (!response.ok) throw new SourceError(response.status, null);
  const sent = z.object({ ok: z.literal(true), ts: z.string().optional() }).parse(await response.json());
  return { channel, ts: sent.ts };
}
