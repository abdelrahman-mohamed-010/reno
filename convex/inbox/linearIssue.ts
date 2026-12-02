// An inbox item that created or updated a Linear issue: the issue as it is in Linear now (status, priority, assignee,
// project, labels), read with the person's Linear connection when the item is shown, and the person's own changes to
// it, made from the item the way Linear makes them. Each change is one choice by the person; writes never retry.
import { ConvexError, v, type Infer } from 'convex/values';
import { z } from 'zod';
import { action, internalQuery, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { assertWorkspace, requireUser } from '../model/auth';
import { decrypt } from '../model/crypto';
import { linear } from '../integrations/providers/linear';
import { jsonBody, noRetry, ProviderReadError, readJson, readRetry } from '../integrations/providers/http';
import { workspaceId } from '../validators';

/** Linear's issue key, such as ENG-14. */
const issueKey = /^[A-Z][A-Z0-9]*-\d+$/i;
/** Linear's ids are UUIDs. */
const linearId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Linear's colors are hex; anything else isn't shown. */
const hex = z.string().regex(/^#[0-9a-f]{3,8}$/i).optional().catch(undefined);

const issueFields = `id identifier title url priority
  state { id name type color } labels(first: 20) { nodes { id name color parent { name } } }
  assignee { id name displayName avatarUrl } team { id key name } project { id name color }`;

const issueNode = z.object({
  identifier: z.string(), title: z.string(), url: z.string(),
  priority: z.number().nullable().optional(),
  state: z.object({ id: z.string(), name: z.string(), type: z.string(), color: hex }).nullable().optional(),
  labels: z.object({ nodes: z.array(z.object({
    id: z.string(), name: z.string(), color: hex, parent: z.object({ name: z.string() }).nullable().optional(),
  })) }).nullable().optional(),
  assignee: z.object({ id: z.string(), displayName: z.string().nullable().optional(), name: z.string(), avatarUrl: z.string().nullable().optional() }).nullable().optional(),
  team: z.object({ id: z.string(), key: z.string(), name: z.string() }).nullable().optional(),
  project: z.object({ id: z.string(), name: z.string(), color: hex }).nullable().optional(),
});
const issueShape = z.object({ data: z.object({ issue: issueNode.nullable() }) });

/** Linear's state types: the kind of status, whatever the team named it. */
export type LinearStateType = 'triage' | 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled';
export type LinearIssue = {
  key: string; title: string; url: string;
  state?: { id: string; name: string; type: LinearStateType; color?: string };
  /** 1 Urgent, 2 High, 3 Medium, 4 Low; none when it has no priority. */
  priority?: { level: 1 | 2 | 3 | 4; label: string };
  /** `group`: the label group it's in, such as Type for Type → Bug. */
  labels: { id: string; name: string; color?: string; group?: string }[];
  assignee?: { id: string; name: string; avatarUrl?: string };
  team?: { id: string; key: string; name: string };
  project?: { id: string; name: string; color?: string };
};
/** What each property of the issue can be set to, from the issue's team. `me`: the person whose Linear key this is. */
export type LinearOptions = {
  states: { id: string; name: string; type: LinearStateType; color?: string }[];
  people: { id: string; name: string; avatarUrl?: string; me: boolean }[];
  labels: { id: string; name: string; color?: string; group?: string; groupId?: string }[];
  projects: { id: string; name: string; color?: string }[];
};

const stateTypes: LinearStateType[] = ['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled'];
const isStateType = (type: string): type is LinearStateType => (stateTypes as string[]).includes(type);
const priorityLabels = { 1: 'Urgent', 2: 'High', 3: 'Medium', 4: 'Low' } as const;

function issueOf(issue: z.infer<typeof issueNode>): LinearIssue {
  const level = issue.priority;
  const { state, assignee, project } = issue;
  return {
    key: issue.identifier, title: issue.title, url: issue.url,
    ...state && isStateType(state.type) ? { state: { id: state.id, name: state.name, type: state.type, ...state.color ? { color: state.color } : {} } } : {},
    ...level === 1 || level === 2 || level === 3 || level === 4 ? { priority: { level, label: priorityLabels[level] } } : {},
    labels: (issue.labels?.nodes ?? []).map(({ id, name, color, parent }) => ({ id, name, ...color ? { color } : {}, ...parent ? { group: parent.name } : {} })),
    ...assignee ? { assignee: { id: assignee.id, name: assignee.displayName || assignee.name, ...assignee.avatarUrl ? { avatarUrl: assignee.avatarUrl } : {} } } : {},
    ...issue.team ? { team: issue.team } : {},
    ...project ? { project: { id: project.id, name: project.name, ...project.color ? { color: project.color } : {} } } : {},
  };
}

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

const itemArgs = { workspaceId, actionId: v.string() };

/** The issue the item names (never one the browser names) and the person's Linear key. */
async function connect(ctx: ActionCtx, args: { workspaceId?: Infer<typeof workspaceId>; actionId: string }) {
  const userId = await requireUser(ctx);
  const data = await ctx.runQuery(internal.inbox.linearIssue.context, { userId, workspaceId: args.workspaceId, actionId: args.actionId });
  if (!data) throw new ConvexError('Reno can’t find this item anymore.');
  if (!data.key) throw new ConvexError('This item doesn’t name a Linear issue.');
  if (!data.token) throw new ConvexError('Connect Linear in Settings → Integrations to see this issue.');
  return { key: data.key, token: await decrypt(data.token) };
}

async function readIssueData(token: string, key: string, query: string) {
  try {
    return await readJson(linear(token, query, { id: key }, readRetry));
  } catch (error) {
    if (error instanceof ProviderReadError && (error.status === 401 || error.status === 403)) {
      throw new ConvexError('Your Linear connection can’t read this issue. Check it in Settings → Integrations.');
    }
    throw new ConvexError('Linear didn’t answer. Try again in a moment.');
  }
}

/** The issue as it is in Linear now. */
export const read = action({
  args: itemArgs,
  handler: async (ctx, args): Promise<LinearIssue> => {
    const { key, token } = await connect(ctx, args);
    const parsed = issueShape.safeParse(await readIssueData(token, key, `query RenoIssue($id: String!) { issue(id: $id) { ${issueFields} } }`));
    const issue = parsed.success ? parsed.data.data.issue : null;
    if (!issue || issue.identifier.toUpperCase() !== key) throw new ConvexError(`Linear can’t find ${key}, or your connection can’t see it.`);
    return issueOf(issue);
  },
});

const optionLabel = z.object({ id: z.string(), name: z.string(), color: hex, isGroup: z.boolean(), parent: z.object({ id: z.string(), name: z.string() }).nullable().optional() });
const optionsShape = z.object({ data: z.object({
  viewer: z.object({ id: z.string() }),
  issue: z.object({ identifier: z.string(), team: z.object({
    states: z.object({ nodes: z.array(z.object({ id: z.string(), name: z.string(), type: z.string(), color: hex, position: z.number() })) }),
    members: z.object({ nodes: z.array(z.object({
      id: z.string(), name: z.string(), displayName: z.string().nullable().optional(), avatarUrl: z.string().nullable().optional(), active: z.boolean(), app: z.boolean().optional(),
    })) }),
    labels: z.object({ nodes: z.array(optionLabel) }),
    projects: z.object({ nodes: z.array(z.object({ id: z.string(), name: z.string(), color: hex, status: z.object({ type: z.string() }).nullable().optional() })) }),
  }).nullable() }).nullable(),
  issueLabels: z.object({ nodes: z.array(optionLabel) }),
}) });

const optionsQuery = `query RenoIssueOptions($id: String!) {
  viewer { id }
  issue(id: $id) { identifier team {
    states(first: 100) { nodes { id name type color position } }
    members(first: 250) { nodes { id name displayName avatarUrl active app } }
    labels(first: 250) { nodes { id name color isGroup parent { id name } } }
    projects(first: 100) { nodes { id name color status { type } } }
  } }
  issueLabels(first: 250, filter: { team: { null: true } }) { nodes { id name color isGroup parent { id name } } }
}`;

const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

/**
 * What the issue's status, assignee, labels and project can be set to: the team's statuses in Linear's order, its
 * active members (the person first), its labels and the workspace's (not label groups, which hold labels), and its
 * projects that are still going.
 */
export const options = action({
  args: itemArgs,
  handler: async (ctx, args): Promise<LinearOptions> => {
    const { key, token } = await connect(ctx, args);
    const parsed = optionsShape.safeParse(await readIssueData(token, key, optionsQuery));
    const issue = parsed.success ? parsed.data.data.issue : null;
    if (!parsed.success || !issue?.team || issue.identifier.toUpperCase() !== key) throw new ConvexError(`Linear can’t find ${key}, or your connection can’t see it.`);
    const { team } = issue;
    const me = parsed.data.data.viewer.id;
    const typeRank = (type: string) => stateTypes.indexOf(type as LinearStateType);
    const labels = new Map<string, LinearOptions['labels'][number]>();
    for (const label of [...team.labels.nodes, ...parsed.data.data.issueLabels.nodes]) {
      if (label.isGroup || labels.has(label.id)) continue;
      labels.set(label.id, { id: label.id, name: label.name, ...label.color ? { color: label.color } : {}, ...label.parent ? { group: label.parent.name, groupId: label.parent.id } : {} });
    }
    return {
      states: team.states.nodes.filter(({ type }) => isStateType(type))
        .sort((a, b) => typeRank(a.type) - typeRank(b.type) || a.position - b.position)
        .map(({ id, name, type, color }) => ({ id, name, type: type as LinearStateType, ...color ? { color } : {} })),
      people: team.members.nodes.filter(({ active, app }) => active && !app)
        .map(({ id, name, displayName, avatarUrl }) => ({ id, name: displayName || name, ...avatarUrl ? { avatarUrl } : {}, me: id === me }))
        .sort((a, b) => Number(b.me) - Number(a.me) || byName(a, b)),
      labels: [...labels.values()].sort((a, b) => (a.group ?? a.name).localeCompare(b.group ?? b.name, undefined, { sensitivity: 'base' }) || byName(a, b)),
      projects: team.projects.nodes.filter(({ status }) => status?.type !== 'completed' && status?.type !== 'canceled')
        .map(({ id, name, color }) => ({ id, name, ...color ? { color } : {} })).sort(byName),
    };
  },
});

const id = v.string();
const linearChange = v.union(
  v.object({ field: v.literal('state'), id }),
  v.object({ field: v.literal('priority'), level: v.number() }),
  v.object({ field: v.literal('assignee'), id: v.union(id, v.null()) }),
  v.object({ field: v.literal('project'), id: v.union(id, v.null()) }),
  v.object({ field: v.literal('labels'), add: v.array(id), remove: v.array(id) }),
);
type LinearChange = Infer<typeof linearChange>;

/** Linear's update for one change, after checking each id is one of Linear's. */
function updateInput(change: LinearChange): Record<string, unknown> {
  const ids = (list: (string | null)[]) => {
    if (list.some((value) => value !== null && !linearId.test(value))) throw new ConvexError('That isn’t one of Linear’s choices. Open the list again.');
  };
  switch (change.field) {
    case 'state': ids([change.id]); return { stateId: change.id };
    case 'assignee': ids([change.id]); return { assigneeId: change.id };
    case 'project': ids([change.id]); return { projectId: change.id };
    case 'priority':
      if (![0, 1, 2, 3, 4].includes(change.level)) throw new ConvexError('Linear’s priorities are No priority, Urgent, High, Medium and Low.');
      return { priority: change.level };
    case 'labels':
      if (!change.add.length && !change.remove.length || change.add.length + change.remove.length > 20) throw new ConvexError('Choose the labels to add or remove.');
      ids([...change.add, ...change.remove]);
      return { ...change.add.length ? { addedLabelIds: change.add } : {}, ...change.remove.length ? { removedLabelIds: change.remove } : {} };
  }
}

const noWrite = 'Your Linear key can’t change issues. Connect Linear again with a key that has Write access.';
type GraphqlError = { message?: string; extensions?: { type?: string; code?: string; userPresentableMessage?: string } };
const forbidden = (error: GraphqlError) => /forbidden|permission|not authorized|access/i.test(`${error.extensions?.type} ${error.extensions?.code} ${error.message}`);

/** Changes one property of the issue, as the person, and returns the issue as Linear has it after the change. */
export const update = action({
  args: { ...itemArgs, change: linearChange },
  handler: async (ctx, { change, ...args }): Promise<LinearIssue> => {
    const { key, token } = await connect(ctx, args);
    const input = updateInput(change);
    let reply: Response;
    try {
      reply = await linear(token, `mutation RenoIssueUpdate($id: String!, $input: IssueUpdateInput!) {
        issueUpdate(id: $id, input: $input) { success issue { ${issueFields} } } }`, { id: key, input }, noRetry);
    } catch {
      throw new ConvexError('Linear didn’t answer. Check the issue in Linear, then try again.');
    }
    if (reply.status === 401 || reply.status === 403) throw new ConvexError(noWrite);
    const body = await jsonBody(reply) as { data?: { issueUpdate?: { success?: boolean; issue?: unknown } | null }; errors?: GraphqlError[] } | null;
    const errors = Array.isArray(body?.errors) ? body.errors : [];
    if (errors.some(forbidden)) throw new ConvexError(noWrite);
    const reason = errors[0]?.extensions?.userPresentableMessage ?? errors[0]?.message;
    if (reply.status >= 500 || !body) throw new ConvexError('Linear didn’t answer. Check the issue in Linear, then try again.');
    const parsed = issueNode.safeParse(body.data?.issueUpdate?.issue);
    if (errors.length || body.data?.issueUpdate?.success !== true || !parsed.success) {
      throw new ConvexError(reason ? `Linear didn’t make the change. Linear says: ${reason.replace(/\.$/, '')}.` : 'Linear didn’t make the change. Try again.');
    }
    return issueOf(parsed.data);
  },
});
