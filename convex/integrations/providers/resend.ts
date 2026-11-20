// Resend, for workflow emails: a workspace's own Email connection, else the server's key (AUTH_RESEND_KEY), the same
// one sign-in codes use.
import { env } from '../../_generated/server';
import { jsonBody, noRetry, readRetry, send } from './http';

export { emailAuthConfigured as emailConfigured } from '../../model/features';

export type EmailSender = { key: string; from: string };

export class EmailRateLimit extends Error {
  readonly delay: number;
  constructor(retryAfter: string | null) {
    super('Resend rate limited the email');
    const seconds = Number(retryAfter);
    this.delay = Number.isFinite(seconds) && seconds > 0 ? seconds * 1_000 : 60_000;
  }
}

/** Resend refused the email, with its own reason, such as an unverified domain. */
export class EmailRefused extends Error {
  constructor(readonly status: number, readonly reason: string) {
    super(reason || `Resend returned ${status}`);
  }
}

const address = String.raw`[^\s@<>"]+@[^\s@<>"]+\.[a-zA-Z]{2,}`;
/** `reno@acme.dev` or `Reno <reno@acme.dev>`, as Resend takes it. */
export const senderPattern = new RegExp(`^(?:${address}|[^<>"\\r\\n]{1,80} <${address}>)$`);

export const serverSender = (): EmailSender | undefined =>
  env.AUTH_RESEND_KEY && env.RENO_AUTH_FROM ? { key: env.AUTH_RESEND_KEY, from: env.RENO_AUTH_FROM } : undefined;

/** Sends one email. Never retried: a timed-out send may have gone out. */
export async function sendEmail(message: { to: string; subject: string; text: string; html: string }, sender = serverSender()) {
  if (!sender) throw new Error('Email isn’t configured');
  const response = await send('https://api.resend.com/emails', {
    token: sender.key, retry: noRetry,
    json: { from: sender.from, to: [message.to], subject: message.subject, text: message.text, html: message.html },
  });
  if (response.status === 429) throw new EmailRateLimit(response.headers.get('Retry-After'));
  const body = await jsonBody(response) as { id?: unknown; message?: unknown } | null;
  if (!response.ok) throw new EmailRefused(response.status, typeof body?.message === 'string' ? body.message.slice(0, 200) : '');
  return { id: typeof body?.id === 'string' ? body.id : undefined };
}

/** Throws when a key no longer works. A send-only key can't list domains, which still shows the key exists. */
export async function checkEmailKey(key: string) {
  const response = await send('https://api.resend.com/domains', { token: key, retry: readRetry });
  if (response.ok) return;
  const body = await jsonBody(response) as { name?: unknown } | null;
  if (body?.name === 'restricted_api_key') return;
  throw new Error(`Resend returned ${response.status}`);
}
