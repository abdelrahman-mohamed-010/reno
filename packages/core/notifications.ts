import type { Action, Settings } from './index';

export type ActivityNotifications = 'off' | 'attention' | 'all';
export type SlackChannel = { id: string; name: string; private: boolean };
export type SlackChannelPage = { channels: SlackChannel[]; nextCursor: string };
export type SlackDestination = { kind: 'dm' | 'channel'; id: string };

export function slackDestination(settings: Settings): SlackDestination | undefined {
  if (settings.slackChannel) return { kind: 'channel', id: settings.slackChannel.id };
  if (settings.slackUser) return { kind: 'dm', id: settings.slackUser };
}

export function attentionReason({ reviewed, result, sentryOutcome, reviewRequested }: Action) {
  if (reviewed) return undefined;
  if (result === 'error') return 'The tool call returned an error.';
  if (sentryOutcome?.events) return 'Sentry found new events after resolution.';
  if (reviewRequested) return 'Your capture rule requires review.';
}

export function slackActivityDestination(settings: Settings, item: Action) {
  if (settings.activityNotifications === 'all' ||
      (settings.activityNotifications === 'attention' && attentionReason(item))) return slackDestination(settings);
}
