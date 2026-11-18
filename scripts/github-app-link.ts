// Prints a link that registers the Reno GitHub App with exactly the permissions Reno needs. See docs/github-app.md.
//   pnpm github-app:link https://reno.example.com             register under your account (install on your account only)
//   pnpm github-app:link https://reno.example.com --org acme  register under an organization (install there)
//   add --public to let other accounts and organizations install it
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { org: { type: 'string' }, public: { type: 'boolean' }, name: { type: 'string' } } });
const site = new URL(positionals[0] ?? 'http://127.0.0.1:5173').origin;
const base = values.org ? `https://github.com/organizations/${encodeURIComponent(values.org)}/settings/apps/new` : 'https://github.com/settings/apps/new';
const params = new URLSearchParams({
  name: values.name ?? 'Reno',
  description: 'Checks what coding agents claim and lets you undo what they did, with read-only access except when you click Undo.',
  url: site,
  'callback_urls[]': `${site}/integrations/github/callback`,
  setup_url: `${site}/integrations/github/setup`,
  setup_on_update: 'true',
  request_oauth_on_install: 'false',
  webhook_active: 'false',
  public: values.public ? 'true' : 'false',
  // The smallest set covering every call Reno makes. Each token Reno mints asks for less (read-only for checks).
  metadata: 'read', pull_requests: 'write', issues: 'write', checks: 'read', statuses: 'read',
});
console.log(`${base}?${params}`);
console.log(`
Then, on the app's page on GitHub:
  1. Generate a private key (it downloads a .pem file).
  2. Note the App ID, the Client ID, and generate a client secret.
  3. Set them on the Convex deployment:
     npx convex env set RENO_GITHUB_APP_ID <app id>
     npx convex env set RENO_GITHUB_APP_CLIENT_ID <client id>
     npx convex env set RENO_GITHUB_APP_CLIENT_SECRET <client secret>
     npx convex env set RENO_GITHUB_APP_SLUG <the app's URL name>
     npx convex env set RENO_GITHUB_APP_PRIVATE_KEY -- "$(cat downloaded-key.pem)"`);
