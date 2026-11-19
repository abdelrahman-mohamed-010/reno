// Linear's GraphQL API. Personal API keys (lin_api_...) are sent as is; OAuth tokens as Bearer.
import { send, type RetryPolicy } from './http';

const personalKey = (token: string) => token.startsWith('lin_api_');

/** One GraphQL request to Linear. */
export function linear(token: string, query: string, variables: Record<string, string> = {}, retry?: RetryPolicy) {
  return send('https://api.linear.app/graphql', { token, rawToken: personalKey(token), json: { query, variables }, retry });
}
