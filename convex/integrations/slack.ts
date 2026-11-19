// Slack's Web API. Reads send their fields in the query string; writes as a form or JSON body.
import { send, type RetryPolicy } from './http';

const api = (method: string) => `https://slack.com/api/${method}`;

/** A Slack method called with form fields (POST), such as `auth.test` or `conversations.open`. */
export const slackForm = (method: string, token: string, fields: Record<string, string>, retry?: RetryPolicy) =>
  send(api(method), { token, form: fields, retry });

/** A Slack read method with its fields in the query string (GET), such as `conversations.list`. */
export const slackGet = (method: string, token: string, fields: Record<string, string>, retry?: RetryPolicy) =>
  send(`${api(method)}?${new URLSearchParams(fields)}`, { token, retry });

/** A Slack method called with a JSON body, such as `chat.postMessage`. */
export const slackJson = (method: string, token: string, body: unknown, retry?: RetryPolicy) =>
  send(api(method), { token, json: body, retry });
