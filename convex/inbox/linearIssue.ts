// An inbox item that created or updated a Linear issue: the issue as it is in Linear now (status, priority, labels,
// assignee, team, project), read with the person's Linear connection when the item is shown. Read only.
import { ConvexError, v } from 'convex/values';
import { z } from 'zod';
import { action, internalQuery } from '../_generated/server';
import { internal } from '../_generated/api';
import { assertWorkspace, requireUser } from '../model/auth';
import { decrypt } from '../model/crypto';
import { linear } from '../integrations/providers/linear';
import { ProviderReadError, readJson, readRetry } from '../integrations/providers/http';
import { workspaceId } from '../validators';

/** Linear's issue key, such as ENG-14. */
const issueKey = /^[A-Z][A-Z0-9]*-\d+$/i;
/** Linear's colors are hex; anything else isn't shown. */
const hex = z.string().regex(/^#[0-9a-f]{3,8}$/i).optional().catch(undefined);

const issueShape = z.object({ data: z.object({ issue: z.object({
  identifier: z.string(), title: z.string(), url: z.string(),
  priority: z.number().nullable().optional(), priorityLabel: z.string().nullable().optional(),
  state: z.object({ name: z.string(), type: z.string(), color: hex }).nullable().optional(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string(), color: hex })) }).nullable().optional(),
  assignee: z.object({ displayName: z.string().nullable().optional(), name: z.string(), avatarUrl: z.string().nullable().optional() }).nullable().optional(),
  team: z.object({ key: z.string(), name: z.string() }).nullable().optional(),
  project: z.object({ name: z.string() }).nullable().optional(),
}).nullable() }) });

/** Linear's state types: the kind of status, whatever the team named it. */
export type LinearStateType = 'triage' | 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled';
export type LinearIssue = {
  key: string; title: string; url: string;
  state?: { name: string; type: LinearStateType; color?: string };
  /** 1 Urgent, 2 High, 3 Medium, 4 Low; none when it has no priority. */
  priority?: { level: 1 | 2 | 3 | 4; label: string };
  labels: { name: string; color?: string }[];
  assignee?: { name: string; avatarUrl?: string };
  team?: { key: string; name: string };
  project?: string;
};

const stateTypes = new Set<LinearStateType>(['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled']);
const priorityLabels = { 1: 'Urgent', 2: 'High', 3: 'Medium', 4: 'Low' } as const;

const query = `query RenoIssue($id: String!) { issue(id: $id) {
  identifier title url priority priorityLabel
  state { name type color } labels(first: 12) { nodes { name color } }
  assignee { name displayName avatarUrl } team { key name } project { name }
} }`;

export const context = internalQuery({
  args: { userId: v.string(), workspaceId, actionId: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    await assertWorkspace(ctx, userId, workspaceId);
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) return null;
    const connection = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'linear')).unique();
    const key = item.app === 'linear' && (item.type === 'issue_create' || item.type === 'issue_update') && item.refs.issue && issueKey.test(item.refs.issue)
      ? item.refs.issue.toUpperCase() : undefined;
    return { key, token: connection?.encryptedToken };
  },
});

/** The issue as it is in Linear now. */
export const read = action({
  args: { workspaceId, actionId: v.string() },
  handler: async (ctx, args): Promise<LinearIssue> => {
    const userId = await requireUser(ctx);
    const data = await ctx.runQuery(internal.inbox.linearIssue.context, { userId, ...args });
    if (!data) throw new ConvexError('Reno can’t find this item anymore.');
    if (!data.key) throw new ConvexError('This item doesn’t name a Linear issue.');
    if (!data.token) throw new ConvexError('Connect Linear in Settings → Integrations to see this issue.');
    let answer: unknown;
    try {
      answer = await readJson(linear(await decrypt(data.token), query, { id: data.key }, readRetry));
    } catch (error) {
      if (error instanceof ProviderReadError && (error.status === 401 || error.status === 403)) {
        throw new ConvexError('Your Linear connection can’t read this issue. Check it in Settings → Integrations.');
      }
      throw new ConvexError('Linear didn’t answer. Try again in a moment.');
    }
    const parsed = issueShape.safeParse(answer);
    const issue = parsed.success ? parsed.data.data.issue : null;
    if (!issue || issue.identifier.toUpperCase() !== data.key) throw new ConvexError(`Linear can’t find ${data.key}, or your connection can’t see it.`);
    const level = issue.priority;
    return {
      key: issue.identifier, title: issue.title, url: issue.url,
      ...issue.state && stateTypes.has(issue.state.type as LinearStateType)
        ? { state: { name: issue.state.name, type: issue.state.type as LinearStateType, ...issue.state.color ? { color: issue.state.color } : {} } } : {},
      ...level === 1 || level === 2 || level === 3 || level === 4 ? { priority: { level, label: priorityLabels[level] } } : {},
      labels: (issue.labels?.nodes ?? []).map(({ name, color }) => ({ name, ...color ? { color } : {} })),
      ...issue.assignee ? { assignee: { name: issue.assignee.displayName || issue.assignee.name, ...issue.assignee.avatarUrl ? { avatarUrl: issue.assignee.avatarUrl } : {} } } : {},
      ...issue.team ? { team: issue.team } : {},
      ...issue.project ? { project: issue.project.name } : {},
    };
  },
});
