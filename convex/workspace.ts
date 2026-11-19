import { getAuthUserId } from '@convex-dev/auth/server';
import { ConvexError, v } from 'convex/values';
import { paginationOptsValidator } from 'convex/server';
import { query, mutation, internalMutation, internalQuery, type MutationCtx, type QueryCtx, env } from './_generated/server';
import { defaultSettings, isCaptureRule, needsAttention, providers, slackId, slackMentions, slackUserId, type Action, type Session, type Settings, type Snapshot, type WorkspaceOption } from '../packages/core/index';
import type { Doc, Id } from './_generated/dataModel';
import { internal } from './_generated/api';
import { assertWorkspace, emailAuthConfigured, githubAuthConfigured, requireUser, type WorkspaceScope } from './lib';
import { aiConfigured } from './ai';
import { githubAppConfigured } from './githubApp';
import { action, captureMode, settings, provider, sentryConnection, slackChannel, workspaceId } from './validators';

function activity({ _id, _creationTime, userId: _user, workspaceId: _workspace, ...row }: Doc<'actions'>) {
  return row;
}
function sessionData({ id, repo, branch, folder, startedAt, endedAt }: Doc<'sessions'>, machineLabel?: string): Session {
  return { id, repo, branch, folder, machineLabel, startedAt, endedAt };
}

export const config = query({
  args: {},
  handler: () => ({ github: githubAuthConfigured(), emailCodes: emailAuthConfigured(), claimChecks: aiConfigured(), githubApp: githubAppConfigured(), siteUrl: env.CONVEX_SITE_URL ?? '' }),
});

function personalSettings(ctx: MutationCtx | QueryCtx, userId: string) {
  return ctx.db.query('workspace').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', undefined)).unique();
}

export const list = query({
  args: {},
  handler: async (ctx): Promise<WorkspaceOption[]> => {
    const userId = await requireUser(ctx);
    const [personal, rows] = await Promise.all([
      personalSettings(ctx, userId), ctx.db.query('workspaces').withIndex('by_user_name', (q) => q.eq('userId', userId)).take(50),
    ]);
    return [{ id: 'personal', name: personal?.personalName ?? 'Personal', logo: personal?.personalLogo }, ...rows.map(({ _id, name, logo }) => ({ id: _id, name, logo }))];
  },
});

async function checkWorkspaceName(ctx: MutationCtx, userId: string, raw: string, currentId?: string) {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name || name.length > 48) throw new ConvexError('Enter a workspace name up to 48 characters.');
  const nameKey = name.toLowerCase();
  const [existing, personal] = await Promise.all([
    ctx.db.query('workspaces').withIndex('by_user_name', (q) => q.eq('userId', userId).eq('nameKey', nameKey)).unique(),
    personalSettings(ctx, userId),
  ]);
  if (existing && existing._id !== currentId || currentId !== 'personal' && nameKey === (personal?.personalName ?? 'Personal').toLowerCase()) {
    throw new ConvexError('A workspace with that name already exists.');
  }
  return { name, nameKey, personal };
}

export const create = mutation({
  args: { name: v.string() },
  handler: async (ctx, { name: raw }) => {
    const userId = await requireUser(ctx);
    const { name, nameKey } = await checkWorkspaceName(ctx, userId, raw);
    const rows = await ctx.db.query('workspaces').withIndex('by_user_name', (q) => q.eq('userId', userId)).take(50);
    if (rows.length >= 50) throw new ConvexError('You’ve reached the workspace limit.');
    return ctx.db.insert('workspaces', { userId, name, nameKey });
  },
});

export const updateProfile = mutation({
  args: { workspaceId, name: v.string(), logo: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { workspaceId, name: raw, logo }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const { name, nameKey, personal } = await checkWorkspaceName(ctx, userId, raw, workspaceId ?? 'personal');
    if (typeof logo === 'string' && (logo.length > 24_000 || !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(logo))) {
      throw new ConvexError('Choose a supported logo image.');
    }
    if (workspaceId) {
      await ctx.db.patch('workspaces', workspaceId, { name, nameKey, ...(logo !== undefined && { logo: logo ?? undefined }) });
    } else {
      const fields = { personalName: name, ...(logo !== undefined && { personalLogo: logo ?? undefined }) };
      if (personal) await ctx.db.patch('workspace', personal._id, fields);
      else await ctx.db.insert('workspace', { userId, settings: defaultSettings, ...fields });
    }
  },
});

export const validateScope = internalQuery({
  args: { userId: v.string(), workspaceId },
  handler: async (ctx, { userId, workspaceId }) => assertWorkspace(ctx, userId, workspaceId),
});

export const snapshot = query({
  args: { workspaceId, overviewOnly: v.optional(v.boolean()) },
  handler: async (ctx, { workspaceId, overviewOnly }): Promise<Snapshot | null> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const user = await ctx.db.get('users', userId);
    if (!user || user.isAnonymous || !user.email && user.name === 'Local workspace') return null;
    await assertWorkspace(ctx, userId, workspaceId);
    const [workspace, actions, sessions, machines, connections, folders, unread] = await Promise.all([
      ctx.db.query('workspace').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).unique(),
      ctx.db.query('actions').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).order('desc').take(overviewOnly ? 51 : 200),
      overviewOnly ? [] : ctx.db.query('sessions').withIndex('by_user_workspace_start', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).order('desc').take(100),
      ctx.db.query('machines').withIndex('by_user', (q) => q.eq('userId', userId)).take(100),
      ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).collect(),
      ctx.db.query('folderLinks').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).collect(),
      overviewOnly ? ctx.db.query('actions').withIndex('by_user_workspace_reviewed_at', (q) =>
        q.eq('userId', userId).eq('workspaceId', workspaceId).lt('reviewed', true)).take(101) : [],
    ]);
    const machineLabels = new Map(machines.map(({ _id, label }) => [_id, label]));
    const recent = overviewOnly ? actions.slice(0, 50) : [];
    return {
      user: { name: user.name ?? 'Reno', login: user.email ?? '' },
      actions: overviewOnly ? [] : actions.map(activity),
      sessions: sessions.map((session) => sessionData(session, session.machineId ? machineLabels.get(session.machineId) : undefined)),
      machines: machines.map(({ _id, label, createdAt, revokedAt, lastSeenAt, folderRouting }) => ({ id: _id, label, createdAt, revokedAt, lastSeenAt, folderRouting })),
      folders: folders.map(({ _id, machineId, path, status, checkedAt }) => ({ id: _id, machineId, path, status, checkedAt })),
      integrations: providers.map((key) => {
        const row = connections.find((entry) => entry.provider === key);
        return { provider: key, connected: Boolean(row), lastSyncAt: row?.lastSyncAt, error: row?.error, sentry: row?.sentry, warning: row?.warning,
          githubApp: row?.githubApp && { installations: row.githubApp.installations.map(({ account, type, selection }) => ({ account, type, selection })) } };
      }),
      settings: workspace?.settings ?? defaultSettings,
      activity: overviewOnly ? { total: recent.length, attention: recent.filter(needsAttention).length,
        sessions: new Set(recent.map(({ sessionId }) => sessionId)).size, partial: actions.length > recent.length } : undefined,
      unread: overviewOnly ? { total: Math.min(100, unread.length),
        attention: unread.slice(0, 100).filter(needsAttention).length, partial: unread.length > 100 } : undefined,
    };
  },
});

async function sessionsWithDevices(ctx: QueryCtx, sessions: (Doc<'sessions'> | null)[], scope: WorkspaceScope) {
  const scoped = sessions.filter((session): session is Doc<'sessions'> =>
    !!session && session.userId === scope.userId && session.workspaceId === scope.workspaceId);
  const ids = new Set(scoped.flatMap(({ machineId }) => machineId ? [machineId] : []));
  const devices = await Promise.all([...ids].map((id) => ctx.db.get('machines', id)));
  const labels = new Map(devices.flatMap((device) => device?.userId === scope.userId ? [[device._id, device.label] as const] : []));
  return scoped.map((session) => sessionData(session, session.machineId ? labels.get(session.machineId) : undefined));
}

const contains = (search: string, fields: (string | undefined)[]) => fields.some((field) => field?.toLowerCase().includes(search));

export const inbox = query({
  args: { workspaceId, attention: v.boolean(), apps: v.array(action.fields.app), sessions: v.array(v.string()), search: v.string(),
    review: v.optional(v.union(v.literal('unreviewed'), v.literal('reviewed'))),
    result: v.optional(action.fields.result), agent: v.optional(v.union(v.literal('claude'), v.literal('cursor'))),
    claims: v.optional(v.union(v.literal('false'), v.literal('partly'), v.literal('cant_tell'), v.literal('true'), v.literal('any'))),
    after: v.optional(v.number()), before: v.optional(v.number()),
    paginationOpts: paginationOptsValidator },
  handler: async (ctx, { workspaceId, attention, apps, sessions, search, review, result: actionResult, agent, claims, after, before, paginationOpts }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const table = ctx.db.query('actions');
    // Every index ends with the action's time, so a date range narrows the index itself instead of filtering rows.
    const start = after ?? 0;
    const end = before ?? Number.MAX_SAFE_INTEGER;
    const scoped = sessions.length === 1
      ? table.withIndex('by_user_workspace_session_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('sessionId', sessions[0]).gte('at', start).lt('at', end))
      : apps.length === 1 ? table.withIndex('by_user_workspace_app_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('app', apps[0]).gte('at', start).lt('at', end))
        : table.withIndex('by_user_workspace_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).gte('at', start).lt('at', end));
    // The index narrows the range; the remaining filters apply page by page, which Convex allows on paginated queries.
    // eslint-disable-next-line @convex-dev/no-filter-in-query
    const result = await scoped.order('desc').filter((q) => q.and(
      apps.length ? q.or(...apps.map((app) => q.eq(q.field('app'), app))) : true,
      sessions.length > 1 ? q.or(...sessions.map((id) => q.eq(q.field('sessionId'), id))) : true,
      review === 'reviewed' ? q.eq(q.field('reviewed'), true)
        : review === 'unreviewed' ? q.neq(q.field('reviewed'), true) : true,
      actionResult ? q.eq(q.field('result'), actionResult) : true,
      agent ? q.eq(q.field('agent'), agent === 'cursor' ? 'cursor' : undefined) : true,
      // "Not true" includes claims that stopped holding later, as in the claim chips.
      claims === 'any' ? q.neq(q.field('claimState'), undefined)
        : claims === 'false' ? q.or(q.eq(q.field('claimState'), 'false'), q.eq(q.field('claimState'), 'broke_later'))
          : claims ? q.eq(q.field('claimState'), claims) : true,
      attention ? q.and(q.neq(q.field('reviewed'), true),
        q.or(q.eq(q.field('result'), 'error'), q.gt(q.field('sentryOutcome.events'), 0), q.eq(q.field('reviewRequested'), true), q.eq(q.field('claimAttention'), true))) : true,
    )).paginate({ ...paginationOpts, numItems: Math.min(paginationOpts.numItems, 100), maximumRowsRead: 512 });
    const sessionIds = new Set(result.page.map(({ sessionId }) => sessionId));
    const rows = await Promise.all([...sessionIds].map((id) => ctx.db.query('sessions')
      .withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique()));
    const metadata = new Map((await sessionsWithDevices(ctx, rows, { userId, workspaceId })).map((session) => [session.id, session]));
    const term = search.trim().toLowerCase();
    // Keep the cursor even when a substring search returns no matches on this page.
    const page = result.page.flatMap((row) => {
      const session = metadata.get(row.sessionId);
      return !term || contains(term, [row.title, row.destination, row.content, row.tool, row.error, session?.branch])
        ? [{ item: activity(row), session }] : [];
    });
    return { ...result, page };
  },
});

export const sessionOptions = query({
  args: { workspaceId, search: v.string(), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { workspaceId, search, paginationOpts }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const result = await ctx.db.query('sessions').withIndex('by_user_workspace_start', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId))
      .order('desc').paginate({ ...paginationOpts, numItems: Math.min(paginationOpts.numItems, 100) });
    const sessions = await sessionsWithDevices(ctx, result.page, { userId, workspaceId });
    const term = search.trim().toLowerCase();
    const page = term ? sessions.filter((session) => contains(term, [session.branch, session.repo, session.folder, session.machineLabel])) : sessions;
    return { ...result, page };
  },
});

export const selectedSessions = query({
  args: { workspaceId, ids: v.array(v.string()) },
  handler: async (ctx, { workspaceId, ids }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const rows = await Promise.all([...new Set(ids)].map((id) => ctx.db.query('sessions')
      .withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique()));
    return sessionsWithDevices(ctx, rows, { userId, workspaceId });
  },
});

export const sessionDetail = query({
  args: { id: v.string(), workspaceId },
  handler: async (ctx, { id, workspaceId }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const session = await ctx.db.query('sessions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    if (!session || session.workspaceId !== workspaceId) return null;
    const [actions, machine] = await Promise.all([
      ctx.db.query('actions').withIndex('by_user_session', (q) => q.eq('userId', userId).eq('sessionId', id)).order('desc').take(200),
      session.machineId ? ctx.db.get('machines', session.machineId) : null,
    ]);
    return { session: sessionData(session, machine?.label), actions: actions.map(activity) };
  },
});

/** One action with its session, as the inbox shows it. Null when it isn't in this workspace. */
async function loadItemDetail(ctx: QueryCtx, userId: string, workspaceId: Id<'workspaces'> | undefined, id: string): Promise<{ item: Action; session?: Session } | null> {
  await assertWorkspace(ctx, userId, workspaceId);
  const action = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
  if (!action || action.workspaceId !== workspaceId) return null;
  const session = await ctx.db.query('sessions')
    .withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', action.sessionId)).unique();
  const [metadata] = await sessionsWithDevices(ctx, [session], { userId, workspaceId });
  return { item: activity(action), session: metadata };
}

export const itemDetail = query({
  args: { id: v.string(), kind: v.optional(v.union(v.literal('claim'), v.literal('action'))), workspaceId },
  handler: async (ctx, { id, kind, workspaceId }): Promise<{ item: Action; session?: Session } | null> => {
    const userId = await requireUser(ctx);
    if (kind === 'claim') { await assertWorkspace(ctx, userId, workspaceId); return null; }
    return loadItemDetail(ctx, userId, workspaceId, id);
  },
});

/** The same item for server code that already knows the signed-in user. */
export const itemForUser = internalQuery({
  args: { userId: v.string(), id: v.string(), workspaceId },
  handler: (ctx, { userId, id, workspaceId }): Promise<{ item: Action; session?: Session } | null> => loadItemDetail(ctx, userId, workspaceId, id),
});

export const review = mutation({
  args: { ids: v.array(v.string()), reviewed: v.boolean(), workspaceId },
  handler: async (ctx, { ids, reviewed, workspaceId }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    for (const id of new Set(ids.slice(0, 200))) {
      const action = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
      if (action && action.workspaceId === workspaceId) await ctx.db.patch('actions', action._id, { reviewed });
    }
  },
});

async function saveSettings(ctx: MutationCtx, { userId, workspaceId }: WorkspaceScope, update: (current: Settings) => Settings) {
  const current = await ctx.db.query('workspace').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).unique();
  const settings = update(current?.settings ?? defaultSettings);
  if (current) await ctx.db.patch('workspace', current._id, { settings });
  else await ctx.db.insert('workspace', { userId, workspaceId, settings });
}

export const updateSettings = mutation({
  args: { value: settings.pick('quietStart', 'quietEnd', 'quietHoursEnabled', 'timeZone', 'overrides', 'summaries', 'activityNotifications', 'claimChecks', 'urgentDuringQuiet').partial(), workspaceId },
  handler: async (ctx, { value, workspaceId }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if ([value.quietStart, value.quietEnd].some((time) => time && !clock.test(time))) throw new ConvexError('Enter quiet hours in HH:MM format.');
    if (value.timeZone) {
      try { new Intl.DateTimeFormat('en', { timeZone: value.timeZone }).format(); }
      catch { throw new ConvexError('Use a valid time zone.'); }
    }
    if (value.overrides && (value.overrides.length > 40 || value.overrides.some(({ pattern }) => !pattern.trim() || pattern.length > 100))) {
      throw new ConvexError('Enter a tool name of up to 100 characters.');
    }
    await saveSettings(ctx, { userId, workspaceId }, (current) => ({ ...current, ...value }));
  },
});

export const updateCaptureRule = mutation({
  args: { workspaceId, rule: v.string(), mode: v.optional(captureMode), enabled: v.optional(v.boolean()) },
  handler: async (ctx, { workspaceId, rule, mode, enabled }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    if (!isCaptureRule(rule)) throw new ConvexError('Capture rule unavailable.');
    const value = mode ?? enabled;
    if (value === undefined) throw new ConvexError('Choose a capture mode.');
    await saveSettings(ctx, { userId, workspaceId }, (current) => ({ ...current, captureRules: { ...current.captureRules, [rule]: value } }));
  },
});

export const updateClaimRule = mutation({
  args: { workspaceId, mode: captureMode },
  handler: async (ctx, { workspaceId, mode }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    await saveSettings(ctx, { userId, workspaceId }, (current) => ({ ...current, claimRule: mode }));
  },
});

export const slackNameTarget = internalQuery({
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

export const saveSlackNames = internalMutation({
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

export const saveSlackRecipient = internalMutation({
  args: { connectionId: v.id('integrations'), encryptedToken: v.string(), memberId: v.string(), name: v.optional(v.string()),
    channel: v.optional(slackChannel) },
  handler: async (ctx, { connectionId, encryptedToken, memberId, name, channel }) => {
    const connection = await ctx.db.get('integrations', connectionId);
    if (connection?.provider !== 'slack' || connection.encryptedToken !== encryptedToken) throw new ConvexError('The Slack connection changed. Reopen the recipient picker.');
    await saveSettings(ctx, connection, (current) => ({ ...current, slackUser: memberId, slackRecipientName: name, slackChannel: channel }));
  },
});

function clearSlackDestination(current: Settings): Settings {
  return { ...current, slackUser: '', slackRecipientName: undefined, slackChannel: undefined };
}

export const revokeMachine = mutation({
  args: { id: v.id('machines') },
  handler: async (ctx, { id }) => {
    const userId = await requireUser(ctx);
    const machine = await ctx.db.get('machines', id);
    if (machine?.userId !== userId) throw new ConvexError('Machine not found.');
    if (!machine.revokedAt) await ctx.db.patch('machines', id, { revokedAt: Date.now() });
  },
});

export const disconnect = mutation({
  args: { provider, workspaceId },
  handler: async (ctx, { provider, workspaceId }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const connection = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', provider)).unique();
    if (connection) {
      await ctx.db.delete('integrations', connection._id);
      if (provider === 'slack') await saveSettings(ctx, { userId, workspaceId }, clearSlackDestination);
    }
  },
});

export const getConnection = internalQuery({
  args: { userId: v.string(), provider, workspaceId },
  handler: (ctx, { userId, provider, workspaceId }) => ctx.db.query('integrations')
    .withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', provider)).unique(),
});
export const slackDirectoryAccess = internalQuery({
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
export const staleConnections = internalQuery({
  args: { now: v.number() },
  handler: (ctx, { now }) => ctx.db.query('integrations').withIndex('by_sync', (q) => q.lt('lastSyncAt', now - 24 * 60 * 60 * 1000)).take(100),
});
export const saveConnection = internalMutation({
  args: { userId: v.string(), workspaceId, provider, encryptedToken: v.string(), project: v.optional(v.string()), team: v.optional(v.string()), sentry: v.optional(sentryConnection), warning: v.optional(v.string()) },
  handler: async (ctx, row) => {
    await assertWorkspace(ctx, row.userId, row.workspaceId);
    const previous = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', row.userId).eq('workspaceId', row.workspaceId).eq('provider', row.provider)).unique();
    const next = { ...row, lastSyncAt: Date.now() };
    if (previous) await ctx.db.replace('integrations', previous._id, next);
    else await ctx.db.insert('integrations', next);
    if (row.provider === 'slack' && (!row.team || row.team !== previous?.team)) {
      await saveSettings(ctx, row, clearSlackDestination);
    }
  },
});
export const connectionStatus = internalMutation({
  // warning: a string sets it, null clears it, absent leaves it.
  args: { id: v.id('integrations'), encryptedToken: v.string(), error: v.optional(v.string()), warning: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { id, encryptedToken, error, warning }) => {
    const integration = await ctx.db.get('integrations', id);
    if (integration?.encryptedToken !== encryptedToken) return;
    await ctx.db.patch('integrations', id, { lastSyncAt: error ? integration.lastSyncAt : Date.now(), error, ...(warning !== undefined && { warning: warning ?? undefined }) });
  },
});

// Account deletion works in batches: one mutation can only read so many documents, so a large account is
// finished by scheduled continuations. Each pass deletes up to deleteBatch rows from every table.
const deleteBatch = 200;

/** Deletes one batch of the account's data. True when nothing is left. */
async function removeAccountBatch(ctx: MutationCtx, userId: string) {
  let done = true;
  const sweep = async <Row>(rows: Row[], remove: (row: Row) => Promise<void>) => {
    for (const row of rows) await remove(row);
    if (rows.length === deleteBatch) done = false;
  };
  for (const table of ['machines', 'pairCodes'] as const) {
    await sweep(await ctx.db.query(table).withIndex('by_user', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete(table, row._id));
  }
  await sweep(await ctx.db.query('workspaces').withIndex('by_user_name', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('workspaces', row._id));
  await sweep(await ctx.db.query('folderLinks').withIndex('by_user_workspace', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('folderLinks', row._id));
  await sweep(await ctx.db.query('workspace').withIndex('by_user_workspace', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('workspace', row._id));
  await sweep(await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('integrations', row._id));
  await sweep(await ctx.db.query('sessions').withIndex('by_user_workspace_start', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('sessions', row._id));
  await sweep(await ctx.db.query('events').withIndex('by_user_id', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('events', row._id));
  await sweep(await ctx.db.query('actions').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('actions', row._id));
  await sweep(await ctx.db.query('claims').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId)).take(deleteBatch), async (row) => {
    for (const job of row.rechecks ?? []) await ctx.scheduler.cancel(job);
    await ctx.db.delete('claims', row._id);
  });
  await sweep(await ctx.db.query('statements').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId)).take(deleteBatch), async (row) => {
    if (row.job && !row.closedAt) await ctx.scheduler.cancel(row.job);
    await ctx.db.delete('statements', row._id);
  });
  await sweep(await ctx.db.query('aiUsage').withIndex('by_user_month', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('aiUsage', row._id));
  await sweep(await ctx.db.query('notifications').withIndex('by_user_key', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('notifications', row._id));
  return done;
}

async function removeAccountData(ctx: MutationCtx, userId: string) {
  if (!await removeAccountBatch(ctx, userId)) await ctx.scheduler.runAfter(0, internal.workspace.continueAccountDeletion, { userId });
}

export const deleteData = mutation({ args: {}, handler: async (ctx) => removeAccountData(ctx, await requireUser(ctx)) });

export const continueAccountDeletion = internalMutation({
  args: { userId: v.string() },
  handler: (ctx, { userId }) => removeAccountData(ctx, userId),
});

export const retention = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const table of ['actions', 'claims', 'statements', 'notifications', 'deliveries'] as const) {
      const rows = await ctx.db.query(table).withIndex('by_at', (q) => q.lt('at', cutoff)).take(200);
      for (const row of rows) {
        if ('rechecks' in row) for (const job of row.rechecks ?? []) await ctx.scheduler.cancel(job);
        if ('job' in row && row.job && !row.closedAt) await ctx.scheduler.cancel(row.job);
        await ctx.db.delete(table, row._id);
      }
    }
    for (const row of await ctx.db.query('events').withIndex('by_at', (q) => q.lt('capture.at', cutoff)).take(200)) await ctx.db.delete('events', row._id);
    for (const row of await ctx.db.query('sessions').withIndex('by_started', (q) => q.lt('startedAt', cutoff)).take(200)) {
      await ctx.db.delete('sessions', row._id);
    }
  },
});

