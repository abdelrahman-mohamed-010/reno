// What provider steps read before they run: for a delivery, the workspace, account, Slack connection and the actions a
// summary or digest covers; for an evidence check, the GitHub and Sentry connections and the session. Loaded from a
// run's scope and event, so a real run (steps.ts) and a test run (test.ts) read exactly the same things.
import type { QueryCtx } from '../../../_generated/server';
import type { Doc } from '../../../_generated/dataModel';
import { defaultSettings } from '../../../../packages/core/index';
import { emailAuthConfigured } from '../../../model/features';
import { toAction } from '../../../model/actions';
import { readerTime } from '../../../model/preferences';
import { workspaceRow } from '../../../model/settings';
import type { DeliveryData } from './delivery';
import type { EvidenceData } from './evidence';
import type { OutwardData } from './outward';

type RunScope = Pick<Doc<'workflowRuns'>, 'userId' | 'workspaceId' | 'event'>;

/** Everything a Slack message or email needs except what earlier steps found, which only a real run has. */
export async function loadDeliveryData(ctx: QueryCtx, { userId, workspaceId, event }: RunScope): Promise<Omit<DeliveryData, 'findings'>> {
  const userKey = ctx.db.normalizeId('users', userId);
  const connection = (provider: 'slack' | 'email') => ctx.db.query('integrations')
    .withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', provider)).unique();
  const [row, workspace, user, slack, email, time] = await Promise.all([
    workspaceRow(ctx, { userId, workspaceId }), workspaceId ? ctx.db.get('workspaces', workspaceId) : null,
    userKey ? ctx.db.get('users', userKey) : null,
    connection('slack'), connection('email'), readerTime(ctx, { userId, workspaceId }),
  ]);
  let rows: Doc<'actions'>[] = [];
  let partial = false;
  let sessionId = event.type === 'session' ? event.sessionId : undefined;
  if (event.type === 'session') {
    rows = (await ctx.db.query('actions').withIndex('by_user_workspace_session_at', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('sessionId', event.sessionId)).take(150));
  } else if (event.type === 'schedule') {
    const limit = 500;
    rows = await ctx.db.query('actions').withIndex('by_user_workspace_at', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).gte('at', event.since).lt('at', event.at)).order('desc').take(limit);
    partial = rows.length === limit;
  } else if ('actionId' in event) {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', event.actionId)).unique();
    if (item && item.workspaceId === workspaceId) sessionId = item.sessionId;
  }
  const sessionRow = sessionId
    ? await ctx.db.query('sessions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', sessionId)).unique()
    : null;
  const session = sessionRow && sessionRow.workspaceId === workspaceId
    ? { repo: sessionRow.repo, branch: sessionRow.branch, folder: sessionRow.folder, startedAt: sessionRow.startedAt, endedAt: sessionRow.endedAt }
    : undefined;
  return {
    settings: row?.settings ?? defaultSettings, name: workspace?.name ?? row?.personalName ?? 'Personal',
    email: user?.email, emailEnabled: Boolean(email?.sender) || emailAuthConfigured(),
    emailSender: email?.sender ? { _id: email._id, encryptedToken: email.encryptedToken, sender: email.sender, error: email.error } : null,
    slack: slack && { _id: slack._id, encryptedToken: slack.encryptedToken, team: slack.team, error: slack.error },
    actions: rows.map(toAction), partial, time, session,
  };
}

export async function loadEvidenceData(ctx: QueryCtx, { userId, workspaceId, event }: RunScope): Promise<EvidenceData> {
  const connection = (provider: 'github' | 'sentry') => ctx.db.query('integrations')
    .withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', provider)).unique();
  const actionId = 'actionId' in event ? event.actionId : undefined;
  const item = actionId ? await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique() : null;
  const sessionId = event.type === 'session' ? event.sessionId : item && item.workspaceId === workspaceId ? item.sessionId : undefined;
  const [github, sentry, session] = await Promise.all([
    connection('github'), connection('sentry'),
    sessionId ? ctx.db.query('sessions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', sessionId)).unique() : null,
  ]);
  return {
    github: github && { encryptedToken: github.encryptedToken, githubApp: github.githubApp },
    sentry: sentry?.sentry ? { connection: sentry.sentry, encryptedToken: sentry.encryptedToken } : null,
    session: session && session.workspaceId === workspaceId ? { repo: session.repo, branch: session.branch } : null,
  };
}

/** Connections, session metadata, and session actions for GitHub & Linear outbound actions. */
export async function loadOutwardData(ctx: QueryCtx, { userId, workspaceId, event }: RunScope): Promise<Omit<OutwardData, 'findings'>> {
  const connection = (provider: 'github' | 'linear') => ctx.db.query('integrations')
    .withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', provider)).unique();
  const actionId = 'actionId' in event ? event.actionId : undefined;
  const [row, workspace, github, linear, time, item] = await Promise.all([
    workspaceRow(ctx, { userId, workspaceId }),
    workspaceId ? ctx.db.get('workspaces', workspaceId) : null,
    connection('github'),
    connection('linear'),
    readerTime(ctx, { userId, workspaceId }),
    actionId ? ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique() : null,
  ]);
  const sessionId = event.type === 'session' ? event.sessionId : item && item.workspaceId === workspaceId ? item.sessionId : undefined;
  const [sessionRow, actionRows] = await Promise.all([
    sessionId ? ctx.db.query('sessions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', sessionId)).unique() : null,
    sessionId
      ? ctx.db.query('actions').withIndex('by_user_workspace_session_at', (q) =>
        q.eq('userId', userId).eq('workspaceId', workspaceId).eq('sessionId', sessionId)).take(150)
      : Promise.resolve([]),
  ]);
  const session = sessionRow && sessionRow.workspaceId === workspaceId
    ? { repo: sessionRow.repo, branch: sessionRow.branch, folder: sessionRow.folder, startedAt: sessionRow.startedAt, endedAt: sessionRow.endedAt }
    : undefined;
  return {
    name: workspace?.name ?? row?.personalName ?? 'Personal',
    github: github && { encryptedToken: github.encryptedToken, githubApp: github.githubApp },
    linear: linear && { encryptedToken: linear.encryptedToken },
    actions: actionRows.map(toAction),
    session,
    time,
    redactions: row?.settings.redactions,
  };
}
