// Slack people, channels and names: the pickers for where a workflow sends Slack messages, and readable names for IDs
// in captured messages.
import { ConvexError, v } from 'convex/values';
import { internalMutation, internalQuery, action, internalAction, type ActionCtx } from '../_generated/server';
import type { Id } from '../_generated/dataModel';
import { internal } from '../_generated/api';
import { slackDmNameScope, slackId, slackMentions, slackUserId, type SlackChannelPage, type SlackDirectoryPage } from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { decrypt } from '../model/crypto';
import { availableChannel, channelError, directoryMember, readSlackDestination, readSlackDmAsPerson, readSlackMember, slackChannelsResponse, slackDirectoryResponse, slackRead, slackUserResponse, type SlackNameLookup } from './providers/slack';
import { workspaceId } from '../validators';

export const nameTarget = internalQuery({
  args: { userId: v.string(), workspaceId, actionId: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId || item.app !== 'slack') return null;
    const destinations = [item.destination, item.refs.channel];
    const channel = item.slackNames?.channel ? undefined : destinations.find((value) => value && slackUserId.test(value))
      ?? destinations.find((value) => value && slackId.test(value));
    const knownPeople = new Set(item.slackNames?.people.map(({ id }) => id));
    const mentions = slackMentions(item.content).filter((id) => !knownPeople.has(id));
    return channel || mentions.length ? { channel, mentions } : null;
  },
});

export const saveNames = internalMutation({
  args: { userId: v.string(), workspaceId, actionId: v.string(), connectionId: v.id('integrations'), encryptedToken: v.string(),
    channel: v.optional(v.string()), people: v.array(v.object({ id: v.string(), name: v.string() })),
    zones: v.optional(v.array(v.object({ id: v.string(), name: v.string(), tz: v.string() }))) },
  handler: async (ctx, { userId, workspaceId, actionId, connectionId, encryptedToken, channel, people, zones = [] }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    const connection = await ctx.db.get('integrations', connectionId);
    if (!item || item.workspaceId !== workspaceId || item.app !== 'slack' || connection?.encryptedToken !== encryptedToken) return false;
    const knownPeople = new Map([...(item.slackNames?.people ?? []), ...people].map((person) => [person.id, person]));
    const name = item.slackNames?.channel ?? channel;
    const person = name?.startsWith('DM with ') ? name.slice('DM with '.length) : undefined;
    // Only generic titles are renamed; a title with a real place already says where it went.
    const renamed: Record<string, string> = {
      'Sent a Slack message': `Sent a message ${person ? `to ${person}` : `in ${name}`}`,
      'Tried to send a Slack message': `Tried to post ${person ? `to ${person}` : `in ${name}`}`,
      'Shared a file in Slack': `Shared a file ${person ? `with ${person}` : `in ${name}`}`,
      'Scheduled a Slack message': `Scheduled a message ${person ? `to ${person}` : `in ${name}`}`,
    };
    // A reaction: "Reacted ✅ on a Slack message" → "Reacted ✅ in #general".
    const reaction = /^(Reacted(?: \S+)?|Removed the (?:\S+ )?reaction) on a Slack message$/.exec(item.title);
    const title = !name ? item.title : renamed[item.title] ?? (reaction ? `${reaction[1]} in ${person ? `a DM with ${person}` : name}` : item.title);
    const knownZones = new Map([...(item.slackNames?.zones ?? []), ...zones].map((zone) => [zone.id, zone]));
    await ctx.db.patch('actions', item._id, {
      slackNames: { channel: name, people: [...knownPeople.values()], ...knownZones.size ? { zones: [...knownZones.values()].slice(0, 20) } : {} },
      title, destination: name ?? item.destination,
    });
    return true;
  },
});

export const access = internalQuery({
  args: { userId: v.id('users'), workspaceId },
  handler: async (ctx, { userId, workspaceId }) => {
    await assertWorkspace(ctx, userId, workspaceId);
    const connection = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'slack')).unique();
    if (!connection) throw new ConvexError('Connect Slack to choose a recipient.');
    const user = await ctx.db.get('users', userId);
    return { connection, email: user?.email };
  },
});

export const members = action({
  args: { workspaceId, cursor: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, cursor }): Promise<SlackDirectoryPage> => {
    const userId = await requireUser(ctx);
    const { connection, email } = await ctx.runQuery(internal.integrations.slackDirectory.access, { userId, workspaceId });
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
    return { members, me, nextCursor: result.data.response_metadata?.next_cursor ?? '', team: connection.team };
  },
});

export const channels = action({
  args: { workspaceId, cursor: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, cursor }): Promise<SlackChannelPage> => {
    const userId = await requireUser(ctx);
    const { connection } = await ctx.runQuery(internal.integrations.slackDirectory.access, { userId, workspaceId });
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
      nextCursor: result.data.response_metadata?.next_cursor ?? '', team: connection.team };
  },
});

const slackLookupScope = { workspaceId, actionId: v.string() };

async function lookupSlackNames(ctx: ActionCtx, scope: { userId: string; workspaceId?: Id<'workspaces'>; actionId: string }): Promise<SlackNameLookup> {
  const item = await ctx.runQuery(internal.integrations.slackDirectory.nameTarget, scope);
  if (!item) return {};
  const { userId, workspaceId } = scope;
  const connection = await ctx.runQuery(internal.integrations.connections.get, { userId, workspaceId, provider: 'slack' });
  if (!connection) return { error: 'Connect Slack in this Reno workspace to look up the channel.' };
  let token: string;
  try { token = await decrypt(connection.encryptedToken); }
  catch { return { error: 'Reno couldn’t read the Slack token. Replace it in Settings → Integrations → Slack.' }; }
  const [seen, people] = await Promise.all([
    readSlackDestination(token, item.channel),
    Promise.all(item.mentions.map((id) => readSlackMember(token, id))),
  ]);
  const found = seen.hidden && item.channel ? await dmAsPerson(connection.slackAccount, token, item.channel) ?? seen : seen;
  const names = people.flatMap(({ member }) => member ? [{ id: member.id, name: member.name }] : []);
  // Whose local time a message reached: the DM's other person and those @mentioned, when Slack shares their time zone.
  const zones = [found.recipient, ...people.map(({ member, tz }) => member && { ...member, tz })]
    .flatMap((person) => person?.tz ? [{ id: person.id, name: person.name, tz: person.tz }] : []);
  if (found.channel || names.length) {
    const saved = await ctx.runMutation(internal.integrations.slackDirectory.saveNames, {
      ...scope, connectionId: connection._id, encryptedToken: connection.encryptedToken, channel: found.channel, people: names, zones,
    });
    if (!saved) return { error: 'The Slack connection changed. Try the lookup again.' };
  }
  // The name or why not, as before: who the DM was with and their time zone stay on the item.
  return { ...found.channel !== undefined && { channel: found.channel }, ...found.error !== undefined && { error: found.error } };
}

/**
 * A DM the bot isn't in, named with the person's own Slack account when it's added (docs/slack-as-you.md). Without
 * im:read on it, says what to add; without the account, nothing changes (Reno doesn't ask for a token just for names).
 */
async function dmAsPerson(account: { encryptedToken: string; scopes?: string[] } | undefined, botToken: string, channel: string) {
  if (!account) return undefined;
  // No scopes stored means Slack didn't name them: Slack answers the call itself.
  if (account.scopes?.length && !account.scopes.includes(slackDmNameScope)) {
    return { error: 'The Slack app can’t see this direct message. To name it, add im:read to your Slack account’s User Token Scopes, reinstall the app and paste the new token in Settings → Integrations → Slack.' };
  }
  let personToken: string;
  try { personToken = await decrypt(account.encryptedToken); }
  catch { return { error: 'Reno couldn’t read your Slack account’s token. Replace it in Settings → Integrations → Slack.' }; }
  return readSlackDmAsPerson(personToken, botToken, channel);
}

export const resolveNames = internalAction({
  args: { ...slackLookupScope, userId: v.string() },
  handler: async (ctx, scope): Promise<void> => { await lookupSlackNames(ctx, scope); },
});

export const loadNames = action({
  args: slackLookupScope,
  handler: async (ctx, args): Promise<SlackNameLookup> => {
    const userId = await requireUser(ctx);
    await ctx.runQuery(internal.workspaces.manage.validateScope, { userId, workspaceId: args.workspaceId });
    return lookupSlackNames(ctx, { ...args, userId });
  },
});
