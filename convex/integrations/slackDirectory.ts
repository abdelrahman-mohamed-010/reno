// Slack people, channels and names: the notification recipient pickers, and readable names for IDs in captured messages.
import { ConvexError, v } from 'convex/values';
import { internalMutation, internalQuery, action, internalAction, type ActionCtx } from '../_generated/server';
import type { Id } from '../_generated/dataModel';
import { internal } from '../_generated/api';
import { slackId, slackMentions, slackUserId, type SlackChannelPage, type SlackDirectoryPage, type SlackMember } from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { decrypt } from '../model/crypto';
import { saveSettings } from '../model/settings';
import { availableChannel, channelError, channelId, directoryMember, memberId, readSlackDestination, readSlackMember, slackChannelResponse, slackChannelsResponse, slackDirectoryResponse, slackRead, slackUserResponse, type SlackNameLookup } from './providers/slack';
import { slackChannel, workspaceId } from '../validators';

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
    channel: v.optional(v.string()), people: v.array(v.object({ id: v.string(), name: v.string() })) },
  handler: async (ctx, { userId, workspaceId, actionId, connectionId, encryptedToken, channel, people }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    const connection = await ctx.db.get('integrations', connectionId);
    if (!item || item.workspaceId !== workspaceId || item.app !== 'slack' || connection?.encryptedToken !== encryptedToken) return false;
    const knownPeople = new Map([...(item.slackNames?.people ?? []), ...people].map((person) => [person.id, person]));
    const name = item.slackNames?.channel ?? channel;
    const target = name?.startsWith('DM with ') ? `to ${name.slice('DM with '.length)}` : `in ${name}`;
    // Only generic titles are renamed; a title with a real place already says where it went.
    const title = name && item.title === 'Sent a Slack message' ? `Sent a message ${target}`
      : name && item.title === 'Tried to send a Slack message' ? `Tried to post ${target}` : item.title;
    await ctx.db.patch('actions', item._id, { slackNames: { channel: name, people: [...knownPeople.values()] }, title, destination: name ?? item.destination });
    return true;
  },
});

export const saveRecipient = internalMutation({
  args: { connectionId: v.id('integrations'), encryptedToken: v.string(), memberId: v.string(), name: v.optional(v.string()),
    channel: v.optional(slackChannel) },
  handler: async (ctx, { connectionId, encryptedToken, memberId, name, channel }) => {
    const connection = await ctx.db.get('integrations', connectionId);
    if (connection?.provider !== 'slack' || connection.encryptedToken !== encryptedToken) throw new ConvexError('The Slack connection changed. Reopen the recipient picker.');
    await saveSettings(ctx, connection, (current) => ({ ...current, slackUser: memberId, slackRecipientName: name, slackChannel: channel }));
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
    return { members, me, nextCursor: result.data.response_metadata?.next_cursor ?? '' };
  },
});

export const selectRecipient = action({
  args: { workspaceId, memberId: v.string() },
  handler: async (ctx, { workspaceId, memberId: id }): Promise<void> => {
    const userId = await requireUser(ctx);
    const { connection } = await ctx.runQuery(internal.integrations.slackDirectory.access, { userId, workspaceId });
    let recipient: SlackMember | undefined;
    if (id) {
      if (!memberId.test(id) || id.length > 30) throw new ConvexError('Choose an active Slack member.');
      const token = await decrypt(connection.encryptedToken);
      const raw = await slackRead('users.info', token, { user: id }).catch(() => null);
      const result = slackUserResponse.safeParse(raw);
      if (result.success && result.data.ok && result.data.user?.id === id) recipient = directoryMember(result.data.user);
      if (!recipient) throw new ConvexError('Reno couldn’t confirm this Slack member. Check the connection or choose another recipient.');
    }
    await ctx.runMutation(internal.integrations.slackDirectory.saveRecipient, {
      connectionId: connection._id, encryptedToken: connection.encryptedToken, memberId: id, name: recipient?.name,
    });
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
      nextCursor: result.data.response_metadata?.next_cursor ?? '' };
  },
});

export const selectChannel = action({
  args: { workspaceId, channelId: v.string() },
  handler: async (ctx, { workspaceId, channelId: id }): Promise<void> => {
    const userId = await requireUser(ctx);
    const { connection } = await ctx.runQuery(internal.integrations.slackDirectory.access, { userId, workspaceId });
    if (!channelId.test(id)) throw new ConvexError('Choose an available Slack channel.');
    const token = await decrypt(connection.encryptedToken);
    const raw = await slackRead('conversations.info', token, { channel: id }).catch(() => null);
    const result = slackChannelResponse.safeParse(raw);
    const channel = result.success && result.data.ok && result.data.channel?.id === id ? availableChannel(result.data.channel) : undefined;
    if (!channel) throw new ConvexError(channelError(result.success ? result.data.error : undefined));
    await ctx.runMutation(internal.integrations.slackDirectory.saveRecipient, {
      connectionId: connection._id, encryptedToken: connection.encryptedToken, memberId: '', channel,
    });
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
  const [found, people] = await Promise.all([
    readSlackDestination(token, item.channel),
    Promise.all(item.mentions.map((id) => readSlackMember(token, id))),
  ]);
  const names = people.flatMap(({ member }) => member ? [{ id: member.id, name: member.name }] : []);
  if (found.channel || names.length) {
    const saved = await ctx.runMutation(internal.integrations.slackDirectory.saveNames, {
      ...scope, connectionId: connection._id, encryptedToken: connection.encryptedToken, channel: found.channel, people: names,
    });
    if (!saved) return { error: 'The Slack connection changed. Try the lookup again.' };
  }
  return found;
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
