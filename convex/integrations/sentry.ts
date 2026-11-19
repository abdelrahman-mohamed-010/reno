import { ConvexError, v } from 'convex/values';
import { action, internalMutation } from '../_generated/server';
import { internal } from '../_generated/api';
import { needsAttention, slackActivityDestination } from '../../packages/core/index';
import { sentryIssueId, sentryIssueLocation, sentryOrganization, type SentryOutcome } from '../../packages/core/sentry';
import { decrypt } from '../model/crypto';
import { requireUser } from '../model/auth';
import { workspaceRow } from '../model/settings';
import { checkIssue, SentryReadError } from './providers/sentry';
import { sentryOutcome, workspaceId } from '../validators';

export const check = action({
  args: { id: v.string(), workspaceId },
  handler: async (ctx, { id, workspaceId }): Promise<void> => {
    const userId = await requireUser(ctx);
    const detail = await ctx.runQuery(internal.inbox.items.itemForUser, { userId, id, workspaceId });
    const item = detail?.item;
    if (!item || item.app !== 'sentry' || item.type !== 'issue_resolve' || item.result !== 'ok') {
      throw new ConvexError('Choose a captured Sentry resolution.');
    }
    const location = sentryIssueLocation(item.refs.url);
    const issueId = sentryIssueId(item.refs.issue) ?? location?.id;
    if (!issueId) throw new ConvexError('This action is missing a Sentry issue ID.');
    const connection = await ctx.runQuery(internal.integrations.connections.get, { userId, workspaceId, provider: 'sentry' });
    if (!connection?.sentry) throw new ConvexError('Connect Sentry in this workspace to check the issue.');
    const organization = connection.sentry.organization;
    if (!sentryOrganization.test(organization) || [location?.organization, item.refs.sentryOrganization].some((slug) => slug && slug !== organization)) {
      throw new ConvexError('This issue belongs to a different Sentry organization.');
    }
    const checkedAt = Date.now();
    if (item.at > checkedAt) throw new ConvexError('This action is dated in the future. Check the linked device’s clock.');
    let outcome: SentryOutcome;
    try {
      outcome = await checkIssue(connection.sentry, await decrypt(connection.encryptedToken), issueId, item.at, checkedAt);
    } catch (error) {
      if (error instanceof SentryReadError && [401, 403, 404].includes(error.status)) {
        throw new ConvexError('The connected Sentry account couldn’t open this issue. Check the token and organization.');
      }
      throw new ConvexError('Reno couldn’t check this issue in Sentry. Try again.');
    }
    await ctx.runMutation(internal.integrations.sentry.saveCheck, { id, connectionId: connection._id, encryptedToken: connection.encryptedToken, outcome });
  },
});

export const saveCheck = internalMutation({
  args: { id: v.string(), connectionId: v.id('integrations'), encryptedToken: v.string(), outcome: sentryOutcome },
  handler: async (ctx, { id, connectionId, encryptedToken, outcome }) => {
    const connection = await ctx.db.get('integrations', connectionId);
    if (connection?.provider !== 'sentry' || connection.encryptedToken !== encryptedToken) {
      throw new ConvexError('The Sentry connection changed. Check the issue again.');
    }
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', connection.userId).eq('id', id)).unique();
    if (!item || item.workspaceId !== connection.workspaceId || item.app !== 'sentry' || item.type !== 'issue_resolve' || item.result !== 'ok') {
      throw new ConvexError('This Sentry action is unavailable.');
    }
    if ((item.sentryOutcome?.checkedAt ?? 0) <= outcome.checkedAt) {
      await ctx.db.patch('actions', item._id, { sentryOutcome: outcome });
      const checkedItem = { ...item, sentryOutcome: outcome };
      if (!needsAttention(item) && needsAttention(checkedItem)) {
        const { userId, workspaceId } = connection;
        const workspace = await workspaceRow(ctx, { userId, workspaceId });
        const destination = workspace && slackActivityDestination(workspace.settings, checkedItem);
        if (destination) {
          await ctx.scheduler.runAfter(0, internal.notifications.delivery.deliverNotification, {
            notification: { kind: 'sentry', userId, workspaceId, id, destination },
          });
        }
      }
    }
    if ((connection.lastSyncAt ?? 0) <= outcome.checkedAt) await ctx.db.patch('integrations', connectionId, { lastSyncAt: outcome.checkedAt, error: undefined });
  },
});
