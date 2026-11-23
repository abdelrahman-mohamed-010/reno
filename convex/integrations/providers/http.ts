// The one HTTP transport for every integration. Provider clients (github.ts, linear.ts, slack.ts, ...) add their
// base URL, auth style and headers; callers choose how to retry and how to read the reply.

/** How a request is retried. Writes use `noRetry`: a timed-out write may still have reached the provider. */
export type RetryPolicy = {
  attempts: number;
  /** Wait before the next attempt, in milliseconds. `attempt` is the one that just failed, from 0. */
  delay: (attempt: number) => number;
  /** Statuses worth another attempt. Network errors are always retried while attempts remain. */
  retryStatus: (status: number) => boolean;
};

export const noRetry: RetryPolicy = { attempts: 1, delay: () => 0, retryStatus: () => false };

/** Reads shown to people: three attempts with a growing wait, on server errors and network failures. */
export const readRetry: RetryPolicy = { attempts: 3, delay: (attempt) => 250 * 2 ** attempt, retryStatus: (status) => status >= 500 };

/** Claim checks: two attempts, also after a rate limit, since a check runs again later anyway. */
export const checkRetry: RetryPolicy = { attempts: 2, delay: () => 400, retryStatus: (status) => status >= 500 || status === 429 };

export type SendOptions = {
  token: string;
  /** Send the token as is, without "Bearer" (Linear personal API keys). */
  rawToken?: boolean;
  method?: string;
  /** A JSON body, sent with Content-Type: application/json. */
  json?: unknown;
  /** A form body, sent as application/x-www-form-urlencoded. */
  form?: Record<string, string>;
  headers?: Record<string, string>;
  retry?: RetryPolicy;
};

const timeout = 8000;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends one request with Reno's defaults: an 8 second timeout, no redirects, and JSON accepted.
 * Resolves with the last response (whatever its status) once retries are used up; rethrows the last network error.
 */
export async function send(url: string | URL, options: SendOptions): Promise<Response> {
  const { token, rawToken, method, json, form, headers, retry = noRetry } = options;
  const body = json !== undefined ? JSON.stringify(json) : form ? new URLSearchParams(form) : undefined;
  const contentType = json !== undefined ? 'application/json' : form ? 'application/x-www-form-urlencoded' : undefined;
  for (let attempt = 0; ; attempt += 1) {
    const last = attempt === retry.attempts - 1;
    try {
      const response = await fetch(url, {
        method: method ?? (body ? 'POST' : 'GET'), body, redirect: 'error', signal: AbortSignal.timeout(timeout),
        headers: {
          Authorization: rawToken ? token : `Bearer ${token}`, Accept: 'application/json',
          ...(contentType && { 'Content-Type': contentType }), ...headers,
        },
      });
      if (last || !retry.retryStatus(response.status)) return response;
    } catch (error) {
      if (last) throw error;
    }
    await wait(retry.delay(attempt));
  }
}

/** fetch for SDK clients that make their own requests (the AI providers): the same rule of never following a redirect. */
export const providerFetch: typeof fetch = (input, init) => fetch(input, { ...init, redirect: 'error' });

/** The body of a response as JSON, or null for an empty or non-JSON body. */
export async function jsonBody(response: Response): Promise<unknown> {
  const text = response.status === 204 ? '' : await response.text();
  try { return text ? JSON.parse(text) as unknown : null; } catch { return null; }
}

/** A read that came back with an error status. Keeps Retry-After for providers that rate limit (Slack). */
export class ProviderReadError extends Error {
  constructor(readonly status: number, readonly retryAfter: string | null) { super('Provider request failed'); }
}

/** The JSON body of a successful read. Any other status throws a ProviderReadError. */
export async function readJson(request: Promise<Response>): Promise<unknown> {
  const response = await request;
  if (!response.ok) throw new ProviderReadError(response.status, response.headers.get('Retry-After'));
  return response.json();
}
