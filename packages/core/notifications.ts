import type { Action, Settings } from './index';
import type { CaptureMode } from './capture-rules';
import type { ClaimAudience } from './claims';

export type ActivityNotifications = 'off' | 'attention' | 'all';
export type SlackChannel = { id: string; name: string; private: boolean };
export type SlackChannelPage = { channels: SlackChannel[]; nextCursor: string };
export type SlackDestination = { kind: 'dm' | 'channel'; id: string };

export function slackDestination(settings: Settings): SlackDestination | undefined {
  if (settings.slackChannel) return { kind: 'channel', id: settings.slackChannel.id };
  if (settings.slackUser) return { kind: 'dm', id: settings.slackUser };
}

export function attentionReason({ reviewed, result, sentryOutcome, reviewRequested, claimState, claimAttention }: Action) {
  if (reviewed) return undefined;
  if (result === 'error') return 'The tool call returned an error.';
  if (claimState === 'false') return 'A claim in this message isn’t true.';
  if (claimState === 'broke_later') return 'A claim in this message stopped holding.';
  if (sentryOutcome?.events) return 'Sentry found new events after resolution.';
  if (reviewRequested) return 'Your capture rule requires review.';
  if (claimAttention) return 'Your claim rule requires review.';
}

export function slackActivityDestination(settings: Settings, item: Action) {
  if (settings.activityNotifications === 'all' ||
      (settings.activityNotifications === 'attention' && attentionReason(item))) return slackDestination(settings);
}

/** Claim checks need the workspace switch on and a rule that isn't skip for the audience. */
export function claimMode(settings: Settings, audience: ClaimAudience): CaptureMode {
  if (!settings.claimChecks) return 'skip';
  return settings.claimRules?.[audience] ?? 'record';
}
