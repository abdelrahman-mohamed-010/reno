import { ConvexError } from 'convex/values';
import { z } from 'zod';
import { commentTarget, githubCommentLocation, linearCommentLocation } from '../../../packages/core/comments';
import { github, repoPath } from '../../integrations/providers/github';
import { readJson, readRetry } from '../../integrations/providers/http';
import { linear } from '../../integrations/providers/linear';

export type CommentTarget = NonNullable<ReturnType<typeof commentTarget>>;

const githubComment = z.object({ body: z.string(), html_url: z.string(), user: z.object({ login: z.string() }).nullish() });
const linearComment = z.object({
  id: z.string(), body: z.string(), url: z.string(), user: z.object({ name: z.string() }).nullish(),
  issue: z.object({ id: z.string(), identifier: z.string() }).nullish(),
});
const linearFields = 'id body url user { name } issue { id identifier }';

function githubPath(target: Extract<CommentTarget, { app: 'github' }>) {
  return `repos/${repoPath(target.repo)}/${target.kind === 'review' ? 'pulls' : 'issues'}/comments/${target.id}`;
}

function githubSource(target: Extract<CommentTarget, { app: 'github' }>, data: unknown) {
  const row = githubComment.parse(data);
  const location = githubCommentLocation(row.html_url);
  if (location?.id !== target.id || location.kind !== target.kind || location.number !== target.number ||
      location.parent !== target.parent || location.repo.toLowerCase() !== target.repo.toLowerCase()) {
    throw new ConvexError('GitHub returned a different comment.');
  }
  return { id: location.id, url: location.url, body: row.body, author: row.user?.login, destination: undefined };
}

function linearSource(target: Extract<CommentTarget, { app: 'linear' }>, row: z.infer<typeof linearComment>) {
  const location = linearCommentLocation(row.url);
  if (target.id ? row.id.toLowerCase() !== target.id.toLowerCase()
    : !location?.id || location.id.toLowerCase() !== target.hash?.toLowerCase()) {
    throw new ConvexError('Linear returned a different comment.');
  }
  if (target.issue && ![row.issue?.identifier.toUpperCase(), row.issue?.id.toUpperCase()].includes(target.issue)) {
    throw new ConvexError('Linear returned a comment on a different issue.');
  }
  return { id: row.id, url: location?.id ? location.url : undefined, body: row.body, author: row.user?.name, destination: row.issue?.identifier };
}

export async function readComment(token: string, target: CommentTarget) {
  if (target.app === 'github') {
    return githubSource(target, await readJson(github(githubPath(target), { token, retry: readRetry })));
  }
  const statement = `query RenoComment($id: String, $hash: String) { comment(id: $id, hash: $hash) { ${linearFields} } }`;
  const schema = z.object({ data: z.object({ comment: linearComment.nullable() }) });
  const data = schema.safeParse(await readJson(linear(token, statement, target.id ? { id: target.id } : { hash: target.hash ?? '' }, readRetry)));
  if (!data.success || !data.data.data.comment) throw new ConvexError('The connected Linear account couldn’t open this comment.');
  return linearSource(target, data.data.data.comment);
}

export async function writeComment(token: string, target: CommentTarget, currentId: string, body: string) {
  if (target.app === 'github') {
    const response = await readJson(github(githubPath(target), { token, method: 'PATCH', json: { body } }));
    return githubSource(target, response).body;
  }
  const statement = `mutation RenoEditComment($id: String!, $body: String!) {
    commentUpdate(id: $id, input: { body: $body }) { success comment { ${linearFields} } }
  }`;
  const schema = z.object({ data: z.object({ commentUpdate: z.object({ success: z.literal(true), comment: linearComment }) }) });
  const data = schema.safeParse(await readJson(linear(token, statement, { id: currentId, body })));
  if (!data.success) throw new ConvexError('Linear couldn’t save the edit. Check the comment and the connected account’s write access.');
  return linearSource({ ...target, id: currentId }, data.data.data.commentUpdate.comment).body;
}
