// What the agent does later to a message Reno captured: an edit is merged into the original item (its old claims are
// archived and the new text is read again), and a delete of a GitHub or Linear comment is linked to it, in either order.
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { claimAlarm, claimResolution, commentOperation, redact, secretTypes, type Action, type ClaimCheck, type Settings } from '../../../packages/core/index';
import { githubCommentLocation, linearCommentId, linearReviewComment } from '../../../packages/core/comments';
import { archiveClaims, currentClaims, queueClaims, refreshAction } from '../../claims/lib/queue';

function messageOperation(item: Action) {
  if (item.result !== 'ok' || item.undone) return;
  if (item.app === 'slack') return item.type === 'message' ? 'post' : item.type === 'message_edit' ? 'edit' : undefined;
  return commentOperation(item);
}

function githubTarget(item: Action) {
  const location = githubCommentLocation(item.refs.url);
  if (location?.id) return { id: location.id, repo: location.repo.toLowerCase(), kind: location.kind };
  const { commentId: id, repo } = item.refs;
  if (!id || !/^[1-9]\d{0,19}$/.test(id) || !repo || item.type === 'comment_edit') return;
  if (/(?:^|_)review_comment$/.test(item.type) || /(?:^|_)issue_comment$/.test(item.type)) {
    return { id, repo: repo.toLowerCase(), kind: item.type.endsWith('review_comment') ? 'review' : 'issue' };
  }
}

async function sameSource(ctx: MutationCtx, scope: Pick<Doc<'actions'>, 'userId' | 'workspaceId'>, item: Action) {
  const { userId, workspaceId } = scope;
  if (item.app === 'slack') {
    const { channel, messageId } = item.refs;
    if (!channel || !/^[CDG][A-Z0-9]{7,}$/.test(channel) || !messageId || !/^\d{9,}\.[0-9]{6}$/.test(messageId)) return [];
    return ctx.db.query('actions').withIndex('by_user_workspace_message', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('app', 'slack').eq('refs.channel', channel).eq('refs.messageId', messageId)).take(20);
  }
  const github = item.app === 'github' ? githubTarget(item) : undefined;
  const linear = item.app === 'linear' && !linearReviewComment(item) ? linearCommentId(item.refs.commentId) : undefined;
  if (!github && !linear) return [];
  const rows = await ctx.db.query('actions').withIndex('by_user_workspace_comment', (q) =>
    q.eq('userId', userId).eq('workspaceId', workspaceId).eq('app', item.app).eq('refs.commentId', github?.id ?? linear)).take(20);
  return rows.filter((row) => {
    if (!github) return !linearReviewComment(row);
    const target = githubTarget(row);
    return target?.repo === github.repo && target.kind === github.kind;
  });
}

/**
 * Keys found in any version of a message: one the agent edits out was still seen before the edit, and GitHub keeps
 * a comment's edit history.
 */
const keysOf = (...items: Pick<Action, 'secretTypes'>[]) => {
  const found = new Set(items.flatMap((item) => item.secretTypes ?? []));
  return found.size ? { secretTypes: secretTypes.filter((type) => found.has(type)) } : {};
};

export async function mergeCapturedMessage(ctx: MutationCtx, scope: Pick<Doc<'actions'>, 'userId' | 'workspaceId'>, action: Action, settings: Settings) {
  const operation = messageOperation(action);
  if (operation !== 'post' && operation !== 'edit') return;
  const candidates = await sameSource(ctx, scope, action);
  const original = candidates.find((row) => messageOperation(row) === 'post');
  const previousEdit = candidates.find((row) => messageOperation(row) === 'edit' && row.content !== undefined);
  if (operation === 'post') {
    // Another session or device can deliver the original after the edit. Keep the card and checks already shown.
    if (original || !previousEdit || previousEdit.at < action.at) return;
    await ctx.db.patch('actions', previousEdit._id, {
      at: action.at, sessionId: action.sessionId, tool: action.tool, type: action.type, title: action.title, agent: action.agent,
      destination: previousEdit.slackNames?.channel ?? action.destination, refs: action.refs,
      reviewRequested: previousEdit.reviewRequested ?? action.reviewRequested, ...keysOf(previousEdit, action),
      agentEdit: { at: previousEdit.at, tool: previousEdit.tool, sessionId: previousEdit.sessionId, ...previousEdit.agentEdit, original: action.content },
    });
    return { id: previousEdit.id };
  }
  const item = original ?? previousEdit;
  if (!item) return;
  if (action.at < item.at || action.at <= Math.max(item.agentEdit?.at ?? 0, item.commentEdit?.at ?? 0)) return { id: item.id, stale: true };

  const content = action.content === undefined ? undefined : redact(action.content).slice(0, 5000);
  const changed = content === undefined || content !== item.content;
  const agentEdit = {
    revision: changed ? action.id : item.agentEdit?.revision,
    at: action.at, tool: action.tool, sessionId: action.sessionId,
    original: item.agentEdit ? item.agentEdit.original : item.content,
  };
  await ctx.db.patch('actions', item._id, {
    agentEdit, content, commentEdit: undefined, ...keysOf(item, action),
    ...(action.reviewRequested && { reviewRequested: true }),
    ...(changed && { reviewed: false, claimState: undefined, claimAttention: undefined, claimCount: undefined, claimNote: undefined, claimResolved: undefined }),
  });
  if (changed) {
    // A claim that didn't match and is gone from the new text was fixed in this edit. Without the new text, Reno can't say.
    await archiveClaims(ctx, item, content === undefined ? undefined : { at: action.at, content });
    await queueClaims(ctx, settings, { ...scope, actionId: item.id, item: { ...item, content, agentEdit } });
  }
  return { id: item.id, missingBody: content === undefined };
}

const deletable = (item: Action) => item.result === 'ok' && (item.app === 'github' || item.app === 'linear');

/**
 * The comment a post captured now was already deleted by the agent: its delete can arrive first, from another session or
 * device. Returns that delete, so the post is saved as deleted and the two are linked.
 */
export async function deletedBefore(ctx: MutationCtx, scope: Pick<Doc<'actions'>, 'userId' | 'workspaceId'>, action: Action) {
  if (!deletable(action) || commentOperation(action) !== 'post') return undefined;
  const candidates = await sameSource(ctx, scope, action);
  return candidates.find((row) => row.id !== action.id && row.result === 'ok' && commentOperation(row) === 'delete');
}

/**
 * The agent deleted a GitHub or Linear comment Reno captured. The original records it (`live`: deleted by the agent),
 * its claims that didn't match need no attention any more (resolved as `message_gone`), so Undo and corrections are
 * off, and the delete names what it deleted. The delete stays in the record. Returns the original's id.
 */
export async function linkAgentDelete(ctx: MutationCtx, scope: Pick<Doc<'actions'>, 'userId' | 'workspaceId'>, action: Action, rowId: Id<'actions'>, settings: Settings) {
  if (!deletable(action) || commentOperation(action) !== 'delete') return undefined;
  const candidates = await sameSource(ctx, scope, action);
  const original = candidates.find((row) => row.id !== action.id && messageOperation(row) === 'post');
  if (!original) return undefined;
  await ctx.db.patch('actions', original._id, { live: { state: 'deleted', by: 'agent', at: action.at, actionId: action.id } });
  await ctx.db.patch('actions', rowId, { deletes: { actionId: original.id } });
  const claims = await currentClaims(ctx, original.userId, original.id).take(50);
  const now = Date.now();
  for (const claim of claims) {
    // Still checking or fine now: the claim engine resolves it if it turns into an alarm (claims/checking.ts).
    if (claimAlarm(claim.state) && !claimResolution({ state: claim.state, checks: claim.checks as ClaimCheck[], resolved: claim.resolved })) {
      await ctx.db.patch('statements', claim._id, { resolved: { at: now, reason: 'message_gone', since: action.at } });
    }
  }
  if (claims.length) await refreshAction(ctx, original, settings);
  return original.id;
}
