// Where messages go. Workflow steps send through these; a new channel, such as Microsoft Teams, is one more entry.
import type { SlackDestination } from '../../../packages/core/index';
import { sendSlack, SlackRateLimit } from '../../integrations/providers/slack';
import { EmailRateLimit, sendEmail } from '../../integrations/providers/resend';
import { emailBody, type RenderedMessage } from './deliver';

/** Where a message landed, so later messages about the same item can reply under it. */
export type ChannelDelivery = { channel: string; ts?: string };

export const slackChannel = {
  provider: 'slack' as const,
  /** `thread` replies under an earlier message the channel returned. */
  send: (token: string, destination: SlackDestination, message: RenderedMessage, thread?: { channel: string; ts: string }): Promise<ChannelDelivery> =>
    sendSlack(token, destination, message.parts, message.url, thread),
  /** How long to wait before trying again when Slack rate limited the send; undefined for any other error. */
  retryAfter: (error: unknown) => error instanceof SlackRateLimit ? error.delay : undefined,
  /** Shown on the connection in Settings when a message can't be delivered. */
  failure: 'Slack couldn’t deliver Reno’s message. Check the destination and that the Slack app is in the channel.',
};

export const emailChannel = {
  send: (to: string, message: RenderedMessage) => sendEmail({ to, subject: message.subject.slice(0, 200), ...emailBody(message) }),
  retryAfter: (error: unknown) => error instanceof EmailRateLimit ? error.delay : undefined,
  failure: 'Reno couldn’t send the email. Check the Resend key and sender on this server.',
};
