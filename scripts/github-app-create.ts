// Creates the Reno GitHub App with GitHub's manifest flow and stores its credentials on Convex.
// You click "Create GitHub App" once; nothing secret is printed or written to disk. See docs/github-app.md.
//   pnpm github-app:create                                    Reno at http://127.0.0.1:5173, app on your account
//   pnpm github-app:create https://reno.example.com --org acme --public
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  org: { type: 'string' }, public: { type: 'boolean' }, name: { type: 'string' }, 'no-env': { type: 'boolean' },
} });
const site = new URL(positionals[0] ?? 'http://127.0.0.1:5173').origin;
const state = randomBytes(24).toString('hex');
const target = values.org ? `https://github.com/organizations/${encodeURIComponent(values.org)}/settings/apps/new` : 'https://github.com/settings/apps/new';
const html = (title: string, body: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<body style="font:15px system-ui;max-width:520px;margin:80px auto;color:#222"><h1 style="font-size:20px">${title}</h1>${body}</body>`;
const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const port = (server.address() as { port: number }).port;
  if (url.pathname === '/') {
    const manifest = {
      name: values.name ?? 'Reno',
      description: 'Checks what coding agents claim and lets you undo what they did. Read-only, except when you click Undo or Post correction.',
      url: site,
      // Required by GitHub even though Reno uses no webhooks; it stays off.
      hook_attributes: { url: `${site}/github/webhook`, active: false },
      redirect_url: `http://127.0.0.1:${port}/done`,
      callback_urls: [`${site}/integrations/github/callback`],
      setup_url: `${site}/integrations/github/setup`,
      setup_on_update: true,
      request_oauth_on_install: false,
      public: Boolean(values.public),
      // The smallest set covering every call Reno makes. Each token Reno mints asks for less.
      default_permissions: { metadata: 'read', pull_requests: 'write', issues: 'write', checks: 'read', statuses: 'read' },
      default_events: [],
    };
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(html('Opening GitHub…', `<form id="f" method="post" action="${target}?state=${state}">
<input type="hidden" name="manifest" value="${escape(JSON.stringify(manifest))}"><button>Continue to GitHub</button></form>
<script>document.getElementById('f').submit()</script>`));
    return;
  }
  if (url.pathname !== '/done') { response.writeHead(404).end(); return; }
  const code = url.searchParams.get('code');
  if (url.searchParams.get('state') !== state || !code || !/^[\w-]{1,100}$/.test(code)) {
    response.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(html('That didn’t come from this setup', '<p>Run the command again.</p>'));
    return;
  }
  try {
    const reply = await fetch(`https://api.github.com/app-manifests/${code}/conversions`, {
      method: 'POST', headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    });
    if (!reply.ok) throw new Error(`GitHub answered ${reply.status}`);
    const app = await reply.json() as { id: number; slug: string; client_id: string; client_secret: string; pem: string; html_url: string; owner?: { login?: string } };
    const settings: [string, string][] = [
      ['RENO_GITHUB_APP_ID', String(app.id)], ['RENO_GITHUB_APP_SLUG', app.slug], ['RENO_GITHUB_APP_CLIENT_ID', app.client_id],
      ['RENO_GITHUB_APP_CLIENT_SECRET', app.client_secret], ['RENO_GITHUB_APP_PRIVATE_KEY', app.pem],
    ];
    if (!values['no-env']) {
      const cli = resolve('node_modules/convex/bin/main.js');
      for (const [name, value] of settings) {
        // Passed as an argument, never through a shell, and never printed. "--" lets the key start with dashes.
        const result = spawnSync(process.execPath, [cli, 'env', 'set', name, '--', value], { stdio: ['ignore', 'ignore', 'pipe'] });
        if (result.status !== 0) throw new Error(`Couldn’t set ${name} on Convex: ${String(result.stderr).split('\n')[0]}`);
      }
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html('Reno GitHub App created',
      `<p>${escape(app.slug)} is ready${values['no-env'] ? '' : ' and its settings are stored on Convex'}. You can close this tab and go back to Reno → Integrations → GitHub.</p>`));
    console.log(`Created ${app.html_url} (app ${app.id}, owner ${app.owner?.login ?? 'you'}).`);
    console.log(values['no-env'] ? 'Settings were not stored (--no-env).' : 'Stored on Convex: app ID, slug, client ID, client secret and private key. None were printed.');
    console.log('Next: Reno → Integrations → GitHub → Install the GitHub App.');
  } catch (error) {
    response.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' }).end(html('Setup didn’t finish', `<p>${escape(String((error as Error).message))}</p>`));
    console.error(`Setup didn’t finish: ${(error as Error).message}`);
    process.exitCode = 1;
  }
  setTimeout(() => server.close(), 500);
});

server.listen(0, '127.0.0.1', () => {
  const start = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  console.log(`Opening ${start} … Click "Create GitHub App" on GitHub. Waiting up to 10 minutes.`);
  const opener = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', start]] : process.platform === 'darwin' ? ['open', [start]] : ['xdg-open', [start]];
  spawn(opener[0] as string, opener[1] as string[], { stdio: 'ignore', detached: true }).on('error', () => console.log(`Open ${start} in your browser.`)).unref();
  setTimeout(() => { console.error('Timed out. Run the command again.'); process.exit(1); }, 10 * 60_000).unref();
});
