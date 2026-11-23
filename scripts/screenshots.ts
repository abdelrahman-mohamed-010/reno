// Takes the product screenshots in docs/images (README and site) in light and dark, from the real web app with made-up
// data. The app's backend is answered in the browser with the fixture below, so nothing is read from or written to any
// Convex deployment. Needs the web app running (`pnpm dev`) and Microsoft Edge.
//
//   pnpm screenshots
import { chromium, type Page } from '@playwright/test';
import { join } from 'node:path';
import { branches } from '../packages/core/workflows/layout';

const base = process.env.RENO_WEB_URL ?? 'http://127.0.0.1:5173';
const out = process.env.RENO_SHOTS_DIR ?? join(import.meta.dirname, '..', 'docs', 'images');
const workspace = { id: 'acme-corp', name: 'Acme Corp' };
const at = (time: string) => Date.parse(`2026-11-20T${time}:00Z`);
const now = at('13:05');

// The fictional Acme Corp morning: one claim that stopped holding, and four other things that need attention.
const sessions = {
  checkout: { id: 'checkout', repo: 'acme/storefront', branch: 'fix/checkout-timeouts', machineLabel: 'Maya’s MacBook', startedAt: at('09:02') },
  refunds: { id: 'refunds', repo: 'acme/payments', branch: 'feat/refund-retries', machineLabel: 'Maya’s MacBook', startedAt: at('08:40') },
  cleanup: { id: 'cleanup', repo: 'acme/storefront', branch: 'chore/drop-legacy', machineLabel: 'Maya’s MacBook', startedAt: at('09:20') },
  deploy: { id: 'deploy', repo: 'acme/storefront', branch: 'main', machineLabel: 'Maya’s MacBook', startedAt: at('08:50') },
};
const items = [
  { item: { id: 'slack-incident', sessionId: 'checkout', at: at('09:42'), app: 'slack', type: 'message', title: 'Sent a message in #incidents',
    destination: '#incidents', tool: 'mcp__slack__send_message', result: 'ok',
    content: 'CHECKOUT-42 is resolved in Sentry. Checkout hasn’t timed out since the fix.\n\nPlease flag any new checkout timeouts in this thread.',
    refs: { repo: 'acme/storefront', channel: 'CINCIDENTS', messageId: '1795167720.004200' }, claimCount: 1, claimState: 'broke_later', claimAttention: true,
    slackNames: { channel: '#incidents', people: [] } }, session: sessions.checkout },
  { item: { id: 'sentry-resolve', sessionId: 'checkout', at: at('09:40'), app: 'sentry', type: 'issue_resolve', title: 'Resolved a Sentry issue',
    destination: 'CHECKOUT-42', tool: 'mcp__sentry__update_issue', result: 'ok', refs: { issue: 'CHECKOUT-42' },
    sentryOutcome: { events: 7, checkedAt: at('12:42'), capped: false, issueStatus: 'unresolved', url: 'https://acme.sentry.io/issues/42/' } }, session: sessions.checkout },
  { item: { id: 'db-drop', sessionId: 'cleanup', at: at('09:31'), app: 'database', type: 'database_write', title: 'Dropped table legacy_orders',
    destination: 'acme-db', tool: 'Bash', result: 'ok', content: 'drop table legacy_orders;', reviewRequested: true,
    refs: { database: 'supabase', target: 'acme-db', environment: 'production', destructive: true, change: 'Dropped table legacy_orders' } }, session: sessions.cleanup },
  { item: { id: 'linear-refunds', sessionId: 'refunds', at: at('09:25'), app: 'linear', type: 'comment', title: 'Commented on a Linear issue',
    destination: 'PAY-118', tool: 'mcp__linear__create_comment', result: 'ok', refs: { issue: 'PAY-118' },
    content: 'Refund retries are live in production. Closing this out.', claimCount: 1, claimState: 'false', claimAttention: true }, session: sessions.refunds },
  { item: { id: 'vercel-deploy', sessionId: 'deploy', at: at('08:58'), app: 'vercel', type: 'deploy', title: 'Tried to deploy to Vercel',
    destination: 'acme-storefront', tool: 'Bash', result: 'error', content: 'vercel deploy --prebuilt', refs: {},
    error: 'Build failed: missing environment variable STRIPE_WEBHOOK_SECRET.' }, session: sessions.deploy },
];
const claims: Record<string, unknown[]> = {
  'slack-incident': [{
    id: 'claim-1', quote: 'CHECKOUT-42 is resolved in Sentry. Checkout hasn’t timed out since the fix.',
    meaning: 'Sentry issue CHECKOUT-42 stays quiet after the fix.', state: 'broke_later', at: at('09:42'), closed: true,
    checks: [{ name: 'sentry.quiet', args: { issue: 'CHECKOUT-42' }, state: 'fails', done: true,
      note: 'Sentry CHECKOUT-42 had 7 new events since 09:40 UTC.',
      evidence: [{ label: 'Sentry', value: '7 new events since 09:40 UTC', at: at('12:42'), url: 'https://acme.sentry.io/issues/42/' }],
      later: { runs: 1, heldAt: at('09:43') } }],
    correction: 'Update: Sentry CHECKOUT-42 is still happening, so the fix isn’t holding yet. I’m looking into it.',
  }],
};

// The workflow on the canvas: claims Reno couldn't fully check get a second look an hour later.
const definition = branches([
  { key: 'trigger', type: 'trigger.claim_unsure', at: [0, 0] },
  { key: 'wait', type: 'logic.wait', at: [1, 0], after: ['trigger'], settings: { amount: 1, unit: 'hours' } },
  { key: 'recheck', type: 'act.recheck', at: [2, 0], after: ['wait'] },
  { key: 'slack', type: 'act.slack', at: [3, -0.8], after: [['recheck', 'changed']],
    settings: { to: { kind: 'channel', id: 'CALERTS', name: 'agent-alerts', team: 'T0ACME' } } },
  { key: 'filter', type: 'logic.filter', at: [3, 0.7], after: [['recheck', 'same'], ['recheck', 'unknown']],
    settings: { condition: { match: 'all', rules: [{ field: 'reviewed', op: 'is_not' }] } } },
  { key: 'mark', type: 'act.mark', at: [4.3, 0.7], after: ['filter'], settings: { as: 'attention' } },
]);
const workflow = { id: 'wf-recheck', name: 'Send claims Reno can’t check to review', enabled: true, definition, revision: 1, updatedAt: at('09:00') };

const snapshot = {
  user: { name: 'Maya Chen', login: 'maya@acme.example' }, actions: [], sessions: Object.values(sessions),
  machines: [{ id: 'machine-1', label: 'Maya’s MacBook', createdAt: at('08:00') - 864e5 * 30, lastSeenAt: now }],
  folders: [{ id: 'folder-1', machineId: 'machine-1', path: '/Users/maya/acme/storefront', status: 'linked' }],
  integrations: ['github', 'linear', 'slack', 'sentry', 'vercel', 'email'].map((provider) => ({ provider, connected: provider !== 'email', lastSyncAt: now })),
  settings: { quietStart: '', quietEnd: '', overrides: [], claimChecks: true, workflowsMigrated: true,
    workflowSlack: { kind: 'channel', id: 'CALERTS', name: 'agent-alerts', team: 'T0ACME' } },
  activity: { total: 24, attention: 5, sessions: 6, partial: false },
  unread: { total: 24, attention: 5, partial: false },
};

const page1 = (page: unknown[]) => ({ page, isDone: true, continueCursor: 'fixture-end' });
const queries: Record<string, (args: Record<string, unknown>) => unknown> = {
  'system/config:config': () => ({ github: false, emailCodes: false, email: false, claimChecks: true, githubApp: false, siteUrl: base }),
  'system/config:ai': () => ({ claims: 'Claude Haiku', builder: 'Claude Haiku', problem: null }),
  'workspaces/manage:list': () => [{ id: 'personal', name: 'Personal' }, workspace],
  'workspaces/manage:snapshot': () => snapshot,
  'inbox/items:list': (args) => page1(args.attention ? items : items),
  'inbox/items:item': (args) => items.find(({ item }) => item.id === args.id) ?? null,
  'inbox/sessions:options': () => [],
  'inbox/sessions:selected': () => [],
  'claims/review:forAction': (args) => claims[String(args.actionId)] ?? [],
  'workflows/manage:list': () => [{ id: workflow.id, name: workflow.name, enabled: true, updatedAt: workflow.updatedAt, steps: [], problems: 0 }],
  'workflows/manage:get': () => workflow,
  'workflows/runs:pending': () => [],
  'workflows/runs:search': () => page1([]),
  'workflows/builder:state': () => null,
  'workflows/builder:messages': () => page1([]),
  'workflows/builder:history': () => [],
};

const token = `eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.${Buffer.from(JSON.stringify({ sub: 'fixture-maya', iat: Math.floor(Date.now() / 1e3) - 60, exp: Math.floor(Date.now() / 1e3) + 86400 })).toString('base64url')}.fixture`;
const timestamp = (n: number) => { const buffer = Buffer.alloc(8); buffer.writeBigUInt64LE(BigInt(n)); return buffer.toString('base64'); };

async function openApp(page: Page, unknown: Set<string>) {
  await page.clock.setFixedTime(now);
  // Sign-in calls succeed with a fixture token; every other HTTP call is refused, so nothing reaches a real backend.
  await page.route(/\/api\/(action|mutation|query)$/, (route) => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (!String(route.request().postDataJSON()?.path).startsWith('auth:signIn')) return route.abort();
    return route.fulfill({ headers, json: { status: 'success', value: { tokens: { token, refreshToken: 'fixture-refresh' } } } });
  });
  await page.addInitScript((jwt) => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key: string) {
      if (key.startsWith('__convexAuthJWT_')) return jwt;
      if (key.startsWith('__convexAuthRefreshToken_')) return 'fixture-refresh';
      return get.call(this, key);
    };
  }, token);
  // Convex's sync socket, answered with the fixture: each subscribed query gets its value in one transition.
  await page.routeWebSocket(/\/api\/[^/]+\/sync(?:\?|$)/, (ws) => {
    let clock = 0;
    let version = { querySet: 0, ts: timestamp(0), identity: 0 };
    const transition = (fields: Partial<typeof version>, modifications: unknown[] = []) => {
      const endVersion = { ...version, ...fields, ts: timestamp(++clock) };
      ws.send(JSON.stringify({ type: 'Transition', startVersion: version, endVersion, modifications }));
      version = endVersion;
    };
    ws.onMessage((data) => {
      const message = JSON.parse(String(data));
      if (message.type === 'Authenticate') transition({ identity: message.baseVersion + 1 });
      if (message.type !== 'ModifyQuerySet') return;
      transition({ querySet: message.newVersion }, message.modifications.map((change: { type: string; queryId: number; udfPath: string; args: Record<string, unknown>[] }) => {
        if (change.type === 'Remove') return { type: 'QueryRemoved', queryId: change.queryId };
        const path = change.udfPath.replace(/\.js:/, ':');
        const answer = queries[path];
        if (!answer) unknown.add(path);
        return { type: 'QueryUpdated', queryId: change.queryId, value: answer?.(change.args[0] ?? {}) ?? null, logLines: [], journal: null };
      }));
    });
  });
}

const browser = await chromium.launch({ channel: 'msedge' });
const unknown = new Set<string>();
const errors: string[] = [];
try {
  for (const theme of ['light', 'dark'] as const) {
    const context = await browser.newContext({ viewport: { width: 1336, height: 760 }, deviceScaleFactor: 1.5, locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce', colorScheme: theme });
    await context.addInitScript((t) => { try { localStorage.setItem('reno-theme', t); } catch { /* storage refused */ } }, theme);
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    await openApp(page, unknown);

    await page.goto(`${base}/inbox?workspace=${workspace.id}&item=slack-incident`);
    await page.getByText('Suggested correction').first().waitFor({ timeout: 20000 });
    await settle(page, theme);
    await page.screenshot({ path: join(out, `reno-inbox-${theme}.png`), animations: 'disabled', scale: 'device' });

    await page.goto(`${base}/workflows/${workflow.id}?workspace=${workspace.id}`);
    await page.getByText('Check the claim again').first().waitFor({ timeout: 20000 });
    await settle(page, theme);
    await page.screenshot({ path: join(out, `reno-workflows-${theme}.png`), animations: 'disabled', scale: 'device' });
    await context.close();
  }
} finally {
  await browser.close();
  if (unknown.size) console.log('Queries without fixture data:', [...unknown].join(', '));
  if (errors.length) console.log('Page errors:', errors.join(' | '));
}

/** Waits for fonts, takes the theme the app shows, and moves the pointer and focus out of the picture. */
async function settle(page: Page, theme: 'light' | 'dark') {
  const current = await page.locator('html').getAttribute('data-theme');
  if ((current ?? 'light') !== theme) await page.getByRole('button', { name: /dark mode|light mode|theme/i }).first().click();
  await page.mouse.move(1335, 759);
  await page.evaluate(async () => {
    await document.fonts.ready;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.waitForTimeout(400);
}
