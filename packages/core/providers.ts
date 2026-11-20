// The integrations Reno can connect. A new provider starts here; see convex/README.md.
export const providers = ['slack', 'linear', 'github', 'vercel', 'sentry'] as const;
export type Provider = typeof providers[number];
export const providerNames: Record<Provider, string> = {
  slack: 'Slack', linear: 'Linear', github: 'GitHub', vercel: 'Vercel', sentry: 'Sentry',
};

// What can be connected in Settings → Integrations: every app, and Email, which only sends Reno's own messages.
export const integrationProviders = [...providers, 'email'] as const;
export type IntegrationProvider = typeof integrationProviders[number];
export const integrationNames: Record<IntegrationProvider, string> = { ...providerNames, email: 'Email' };
