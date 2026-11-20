// Every integration Reno can connect, in one place. A new provider is added to `providers` in packages/core and
// given an entry here; connecting, the daily connection check and Settings → Integrations all read it.
import { z } from 'zod';
import type { IntegrationProvider, SentryConnection } from '../../../packages/core/index';
import { readJson, readRetry } from './http';
import { github } from './github';
import { linear } from './linear';
import { checkEmailKey } from './resend';
import { slackForm } from './slack';
import { vercel } from './vercel';
import { probeSentry } from './sentry';

/** What a connection stores besides its token. */
export type ConnectionDetails = { project?: string; team?: string; sentry?: SentryConnection };

type Integration = {
  /**
   * Proves the token works with a cheap read, and throws when it doesn't.
   * Slack returns its team ID, which scopes channel lists to that Slack workspace.
   */
  verify(token: string, details: ConnectionDetails): Promise<string | undefined>;
};

export const integrations: Record<IntegrationProvider, Integration> = {
  github: {
    async verify(token) {
      z.object({ login: z.string() }).parse(await readJson(github('user', { token, retry: readRetry })));
      return undefined;
    },
  },
  slack: {
    async verify(token) {
      const reply = await readJson(slackForm('auth.test', token, {}, readRetry));
      return z.object({ ok: z.literal(true), team_id: z.string().optional() }).parse(reply).team_id;
    },
  },
  linear: {
    async verify(token) {
      z.object({ data: z.object({ viewer: z.object({ id: z.string() }) }) }).parse(await readJson(linear(token, '{ viewer { id } }', {}, readRetry)));
      return undefined;
    },
  },
  vercel: {
    async verify(token, { project, team }) {
      const path = `v9/projects/${encodeURIComponent(project ?? '')}${team ? `?teamId=${encodeURIComponent(team)}` : ''}`;
      z.object({ id: z.string() }).parse(await readJson(vercel(path, token, readRetry)));
      return undefined;
    },
  },
  sentry: {
    async verify(token, { sentry }) {
      if (!sentry) throw new Error('Sentry organization is required');
      await probeSentry(sentry, token);
      return undefined;
    },
  },
  // Only the key: the sender's domain is proven by the test email sent when connecting.
  email: {
    async verify(token) {
      await checkEmailKey(token);
      return undefined;
    },
  },
};

/** Proves a token works for its provider. See Integration.verify. */
export const verifyConnection = (provider: IntegrationProvider, token: string, details: ConnectionDetails) => integrations[provider].verify(token, details);
