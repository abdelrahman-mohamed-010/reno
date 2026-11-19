// Where notifications go. Each channel sends through one integration's token; delivery (deliver.ts)
// only talks to this interface, so a new channel, such as email or Microsoft Teams, is one more entry here.
import type { Provider, SlackDestination } from '../../../packages/core/index';
import { sendSlack, SlackRateLimit } from '../../integrations/providers/slack';

/** A message ready to send. `thread` replies under an earlier message the channel returned. */
export type ChannelMessage = { parts: { text: string; url?: string }[]; url?: string; thread?: { channel: string; ts: string } };

/** Where a message landed, so later messages about the same item can reply under it. */
export type ChannelDelivery = { channel: string; ts?: string };

export type NotificationChannel = {
  /** The integration whose connection sends the message. */
  provider: Provider;
  send(token: string, destination: SlackDestination, message: ChannelMessage): Promise<ChannelDelivery>;
  /** How long to wait before trying again when the provider rate limited the send; undefined for any other error. */
  retryAfter(error: unknown): number | undefined;
  /** Shown on the connection in Settings when a message can't be delivered. */
  failure: string;
};

export const slackChannel: NotificationChannel = {
  provider: 'slack',
  send: (token, destination, { parts, url, thread }) => sendSlack(token, destination, parts, url, thread),
  retryAfter: (error) => error instanceof SlackRateLimit ? error.delay : undefined,
  failure: 'Slack couldn’t deliver the Reno notification. Check the destination and permissions.',
};
