import { ConvexError, v } from 'convex/values';
import { action, internalMutation, type ActionCtx, type MutationCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import {
  editableComment, providerNames, redact, slackTextForEditing, slackTextFromEditing, type Action,
} from '../../packages/core/index';
import { requireUser } from '../model/auth';
import { toAction } from '../model/actions';
import { decrypt, randomToken, sha256 } from '../model/crypto';
import { githubAccess } from '../integrations/providers/githubApp';
import { ProviderReadError } from '../integrations/providers/http';
import { readSlackMessage, slackAccountProblem, updateSlackMessage } from '../integrations/providers/slackAccount';
import { readComment, writeComment, type CommentTarget } from './lib/commentSource';
import { workspaceId } from '../validators';

const maxBodyLength = 65_536;
// Slack keeps up to 40,000 characters of a message's text.
const maxSlackLength = 40_000;
const scope = { userId: v.string(), workspaceId, id: v.string() };
type Scope = { userId: string; workspaceId?: Id<'workspaces'>; id: string };
type Edit = NonNullable<Action['commentEdit']>;
type Draft = { body: string; version: string };
type EditTarget = NonNullable<ReturnType<typeof editableComment>>;
type SlackTarget = Extract<EditTarget, { app: 'slack' }>;

function editable(item: Action | undefined) {
  const target = item && editableComment(item);
  if (!target) throw new ConvexError('Reno needs the exact ID of an editable comment. Open it in the original app.');
  return target;
}

function findItem(ctx: MutationCtx, { userId, id }: Scope) {
  return ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
}

export const reserve = internalMutation({
  args: { ...scope, lease: v.string() },
  handler: async (ctx, { lease, ...scope }): Promise<Action> => {
    const item = await findItem(ctx, scope);
    if (!item || item.workspaceId !== scope.workspaceId) throw new ConvexError('This action is unavailable.');
    editable(item);
    if (item.commentEditLease && item.commentEditLease.until > Date.now()) throw new ConvexError('A save is already in progress for this comment.');
    if (item.undoLease && item.undoLease.until > Date.now()) throw new ConvexError('Reno is undoing this comment right now, so it can’t be edited.');
    await ctx.db.patch('actions', item._id, { commentEditLease: { id: lease, until: Date.now() + 120_000 } });
    return toAction(item);
  },
});

export const finish = internalMutation({
  args: { ...scope, lease: v.string(), edit: v.optional(v.object({ at: v.number(), body: v.string() })) },
  handler: async (ctx, { lease, edit, ...scope }) => {
    const item = await findItem(ctx, scope);
    if (!item || item.workspaceId !== scope.workspaceId || item.commentEditLease?.id !== lease) return;
    await ctx.db.patch('actions', item._id, { commentEditLease: undefined, ...(edit && { commentEdit: edit }) });
  },
});

async function editToken(ctx: ActionCtx, { userId, workspaceId }: Scope, target: CommentTarget, level: 'read' | 'write') {
  const connection = await ctx.runQuery(internal.integrations.connections.get, { userId, workspaceId, provider: target.app });
  if (!connection) throw new ConvexError(`Connect ${providerNames[target.app]} in this workspace to edit the comment.`);
  return target.app === 'github' ? githubAccess(connection, target.repo, level) : decrypt(connection.encryptedToken);
}

/** The agent sent it as you, so only your own Slack account can edit it, never Reno's bot. */
async function slackAccount(ctx: ActionCtx, { userId, workspaceId }: Scope) {
  const connection = await ctx.runQuery(internal.integrations.connections.get, { userId, workspaceId, provider: 'slack' });
  if (!connection?.slackAccount) throw new ConvexError('Add your Slack account in Settings → Integrations → Slack to edit messages the agent sent as you.');
  return { token: await decrypt(connection.slackAccount.encryptedToken), id: connection.slackAccount.id };
}

/** The message as Slack has it now, only if it's yours: Reno never edits someone else's message. */
async function currentSlackMessage(token: string, target: SlackTarget, owner: string) {
  const message = await readSlackMessage(token, target);
  if (message.bot || message.user !== owner) throw new ConvexError('This message was sent from another Slack account, so Reno won’t edit it.');
  return message;
}

async function versionOf(target: CommentTarget, current: { id: string; body: string }) {
  return sha256(JSON.stringify([target.app, target.app === 'github' ? target.url : target.issue, current.id, current.body]));
}

const slackVersion = (target: SlackTarget, current: { text: string; edited?: string }) =>
  sha256(JSON.stringify(['slack', target.channel, target.ts, current.text, current.edited ?? '']));

function providerError(error: unknown, provider: string, saving: boolean) {
  if (error instanceof ConvexError) return error;
  if (error instanceof ProviderReadError) {
    if (error.status === 401 || error.status === 403) return new ConvexError(`Check the connected ${provider} account’s permissions for this comment.`);
    if (error.status === 404) return new ConvexError(`The connected ${provider} account couldn’t find this comment.`);
    if (error.status === 422) return new ConvexError(`${provider} didn’t accept the edited comment.`);
  }
  return new ConvexError(saving ? `Reno couldn’t confirm the edit. Check the original on ${provider} before retrying.`
    : `Reno couldn’t load the current comment from ${provider}.`);
}

const slackError = (error: unknown, saving: boolean) =>
  error instanceof ConvexError ? error : new ConvexError(slackAccountProblem(error, saving ? 'edit' : 'read'));

const people = (item: Action) => item.slackNames?.people ?? [];

export const prepare = action({
  args: { id: v.string(), workspaceId },
  handler: async (ctx, args): Promise<Draft> => {
    const scope = { ...args, userId: await requireUser(ctx) };
    const detail = await ctx.runQuery(internal.inbox.items.itemForUser, scope);
    const target = editable(detail?.item);
    if (target.app === 'slack') {
      try {
        const account = await slackAccount(ctx, scope);
        const current = await currentSlackMessage(account.token, target, account.id);
        if (current.text.length > maxSlackLength || redact(current.text) !== current.text) {
          throw new ConvexError('This message can’t be safely edited in Reno. Edit it in Slack.');
        }
        return { body: slackTextForEditing(current.text, people(detail!.item)), version: await slackVersion(target, current) };
      } catch (error) {
        throw slackError(error, false);
      }
    }
    try {
      const current = await readComment(await editToken(ctx, scope, target, 'read'), target);
      if (current.body.length > maxBodyLength || redact(current.body) !== current.body) {
        throw new ConvexError('This comment can’t be safely edited in Reno. Edit it in the original app.');
      }
      return { body: current.body, version: await versionOf(target, current) };
    } catch (error) {
      throw providerError(error, providerNames[target.app], false);
    }
  },
});

export const save = action({
  args: { id: v.string(), workspaceId, body: v.string(), version: v.string() },
  handler: async (ctx, { body, version, ...args }): Promise<Edit> => {
    const scope = { ...args, userId: await requireUser(ctx) };
    if (!body.trim() || body.length > maxBodyLength) throw new ConvexError('Enter a comment between 1 and 65,536 characters.');
    const lease = randomToken('edit_');
    const item = await ctx.runMutation(internal.inbox.commentEdits.reserve, { ...scope, lease });
    const target = editable(item);
    let edit: Edit | undefined;
    try {
      if (target.app === 'slack') {
        try {
          const account = await slackAccount(ctx, scope);
          const current = await currentSlackMessage(account.token, target, account.id);
          if (version !== await slackVersion(target, current)) throw new ConvexError('This message changed since you opened it. Copy your draft, then reopen Edit to load the latest version.');
          const text = slackTextFromEditing(body, people(item), current.text);
          if (text.length > maxSlackLength) throw new ConvexError('Slack keeps messages up to 40,000 characters. Shorten it and try again.');
          if (text === current.text) throw new ConvexError('There are no changes to save.');
          edit = { body: redact(await updateSlackMessage(account.token, target, text)), at: Date.now() };
          return edit;
        } catch (error) {
          throw slackError(error, true);
        }
      }
      try {
        const token = await editToken(ctx, scope, target, 'write');
        const current = await readComment(token, target);
        if (version !== await versionOf(target, current)) throw new ConvexError('This comment changed since you opened it. Copy your draft, then reopen Edit to load the latest version.');
        if (current.body === body) throw new ConvexError('There are no changes to save.');
        const saved = await writeComment(token, target, current.id, body);
        edit = { body: redact(saved), at: Date.now() };
        return edit;
      } catch (error) {
        throw providerError(error, providerNames[target.app], true);
      }
    } finally {
      await ctx.runMutation(internal.inbox.commentEdits.finish, { ...scope, lease, edit });
    }
  },
});
