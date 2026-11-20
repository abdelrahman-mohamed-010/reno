import type { IntegrationProvider } from '@reno/core';

export const integrationInfo: Record<IntegrationProvider, { description: string; tokenLabel: string; tokenHint?: string }> = {
  github: { description: 'Check pull request and CI claims, load comments, and undo supported actions.', tokenLabel: 'Personal access token' },
  slack: { description: 'Lets workflows send alerts, digests and session summaries to a DM or channel.', tokenLabel: 'Slack access token', tokenHint: 'Use the Bot token that starts with xoxb-.' },
  linear: { description: 'Check issue claims, load comments, and undo supported actions.', tokenLabel: 'Linear API key' },
  vercel: { description: 'Connect a Vercel project to this workspace.', tokenLabel: 'Vercel access token' },
  sentry: { description: 'Check captured issue resolutions against Sentry events.', tokenLabel: 'Sentry access token' },
  email: { description: 'Send workflow emails from your own address with Resend.', tokenLabel: 'Resend API key', tokenHint: 'A key with Sending access is enough.' },
};
