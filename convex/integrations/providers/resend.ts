// Resend, for workflow emails. The server's own key (AUTH_RESEND_KEY), the same one sign-in codes use.
import { env } from '../../_generated/server';
import { jsonBody, noRetry, send } from './http';

export { emailAuthConfigured as emailConfigured } from '../../model/features';

export class EmailRateLimit extends Error {
  readonly delay: number;
  constructor(retryAfter: string | null) {
    super('Resend rate limited the email');
    const seconds = Number(retryAfter);
    this.delay = Number.isFinite(seconds) && seconds > 0 ? seconds * 1_000 : 60_000;
  }
}

/** Sends one email. Never retried: a timed-out send may have gone out. */
export async function sendEmail(message: { to: string; subject: string; text: string; html: string }) {
  if (!env.AUTH_RESEND_KEY || !env.RENO_AUTH_FROM) throw new Error('Email isn’t configured');
  const response = await send('https://api.resend.com/emails', {
    token: env.AUTH_RESEND_KEY, retry: noRetry,
    json: { from: env.RENO_AUTH_FROM, to: [message.to], subject: message.subject, text: message.text, html: message.html },
  });
  if (response.status === 429) throw new EmailRateLimit(response.headers.get('Retry-After'));
  if (!response.ok) throw new Error(`Resend returned ${response.status}`);
  const body = await jsonBody(response) as { id?: unknown } | null;
  return { id: typeof body?.id === 'string' ? body.id : undefined };
}
