// Linear's GraphQL API. Personal API keys (lin_api_...) are sent as is; OAuth tokens as Bearer.
import { z } from 'zod';
import { readJson, send, type RetryPolicy } from './http';

const personalKey = (token: string) => token.startsWith('lin_api_');

/** One GraphQL request to Linear. */
export function linear(token: string, query: string, variables: Record<string, unknown> = {}, retry?: RetryPolicy) {
  return send('https://api.linear.app/graphql', { token, rawToken: personalKey(token), json: { query, variables }, retry });
}

const issueLinks = z.object({ data: z.object({ issue: z.object({
  identifier: z.string(), attachments: z.object({ nodes: z.array(z.object({ url: z.string() })) }),
}).nullable() }) });

export async function readLinearIssueLinks(token: string, issue: string, retry?: RetryPolicy) {
  const query = 'query RenoIssueAttachments($id: String!) { issue(id: $id) { identifier attachments(first: 50) { nodes { url } } } }';
  const data = issueLinks.safeParse(await readJson(linear(token, query, { id: issue }, retry)));
  const row = data.success ? data.data.data.issue : undefined;
  return row?.identifier.toUpperCase() === issue.toUpperCase() ? row.attachments.nodes.map(({ url }) => url) : [];
}
