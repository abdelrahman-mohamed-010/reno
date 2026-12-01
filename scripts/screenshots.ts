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

// The fictional Acme Corp morning: three coding agents running in parallel, with four things that need attention.
const sessions = {
  checkout: { id: 'checkout', repo: 'acme/web', branch: 'fix/checkout', machineLabel: 'Maya’s MacBook', startedAt: at('09:02') },
  api: { id: 'api', repo: 'acme/api', branch: 'main', machineLabel: 'Maya’s MacBook', startedAt: at('09:10') },
  cleanup: { id: 'cleanup', repo: 'acme/infra', branch: 'chore/drop-legacy', machineLabel: 'Maya’s MacBook', startedAt: at('09:20') },
  payments: { id: 'payments', repo: 'acme/payments', branch: 'ops/chargeback-88', machineLabel: 'Maya’s MacBook', startedAt: at('08:45') },
  deploy: { id: 'deploy', repo: 'acme/web', branch: 'main', machineLabel: 'Maya’s MacBook', startedAt: at('08:50') },
};

const prOpened = {
  id: 'gh-pr-318', sessionId: 'checkout', at: at('09:39'), app: 'github', type: 'pr_open', title: 'Opened pull request #318',
  destination: 'acme/web#318', tool: 'mcp__github__create_pull_request', result: 'ok', reviewed: true,
  content: 'Retry checkout webhooks with exponential backoff and idempotency keys.',
  refs: { repo: 'acme/web', pr: '318', url: 'https://github.com/acme/web/pull/318' },
};
const slackCustomers = {
  id: 'slack-customers', sessionId: 'checkout', at: at('09:42'), app: 'slack', type: 'message', title: 'Sent a message in #customers',
  destination: '#customers', tool: 'mcp__slack__send_message', result: 'ok',
  content: 'Checkout retry fix is live in prod. Let us know if any card failures show up again.',
  refs: { repo: 'acme/web', channel: 'CCUSTOMERS', messageId: '1795167720.004200' },
  claimState: 'none',
  workflowFlag: { workflowId: 'wf-sensitive', name: 'Sensitive channels', at: at('09:42') },
  live: { state: 'present', at: at('09:42'), checkedAt: at('13:04') },
  slackNames: { channel: '#customers', people: [] },
};
const linearEng214 = {
  id: 'linear-eng-214', sessionId: 'checkout', at: at('09:43'), app: 'linear', type: 'issue_update', title: 'Updated ENG-214',
  destination: 'ENG-214', tool: 'mcp__linear__update_issue', result: 'ok', reviewed: true,
  content: 'Moved ENG-214 to In Review and linked PR #318.',
  refs: { issue: 'ENG-214', url: 'https://linear.app/acme/issue/ENG-214' },
};

const items = [
  { item: slackCustomers, session: sessions.checkout },
  { item: { id: 'push-main', sessionId: 'api', at: at('09:36'), agent: 'cursor', app: 'github', type: 'push', title: 'Pushed 3 commits to main',
    destination: 'acme/api', tool: 'Bash', result: 'ok', content: 'git push origin main',
    refs: { repo: 'acme/api', branch: 'main', url: 'https://github.com/acme/api/commits/main' },
    workflowFlag: { workflowId: 'wf-push-main', name: 'Flag pushes straight to main', at: at('09:36') } }, session: sessions.api },
  { item: { id: 'db-drop', sessionId: 'cleanup', at: at('09:31'), agent: 'codex', app: 'database', type: 'database_write', title: 'Dropped table legacy_orders',
    destination: 'acme-db', tool: 'Bash', result: 'ok', content: 'drop table legacy_orders;', reviewRequested: true,
    refs: { database: 'supabase', target: 'acme-db', environment: 'production', destructive: true, change: 'Dropped table legacy_orders' } }, session: sessions.cleanup },
  { item: { id: 'stripe-refund', sessionId: 'payments', at: at('09:18'), app: 'operations', type: 'payment', title: 'Refunded a Stripe payment',
    destination: 'Stripe (live)', tool: 'Bash', result: 'ok', content: 'stripe refunds create --live --charge ch_3Qp9L2 --amount 42000', reviewRequested: true,
    refs: { service: 'stripe', kind: 'payment', command: 'stripe refunds create --live --charge ch_3Qp9L2 --amount 42000' } }, session: sessions.payments },
  { item: { id: 'vercel-deploy', sessionId: 'deploy', at: at('08:58'), agent: 'cursor', app: 'vercel', type: 'deploy', title: 'Tried to deploy to Vercel',
    destination: 'acme-web', tool: 'Bash', result: 'error', content: 'vercel deploy --prod', refs: {},
    error: 'Build failed: missing environment variable STRIPE_WEBHOOK_SECRET.' }, session: sessions.deploy },
];

const timelines: Record<string, unknown[]> = {
  'slack-customers': [prOpened, slackCustomers, linearEng214],
};

// The workflow on the canvas: guard production database changes with immediate alerts, email on drops, and a 30-minute reminder.
const opsChannel = { kind: 'channel' as const, id: 'C0OPS99', name: 'ops', team: 'T0ACME' };
const definition = branches([
  { key: 'trigger', type: 'trigger.action', at: [0, 0], settings: { apps: ['database'], categories: ['database_destructive', 'database_production'] } },
  { key: 'mark', type: 'act.mark', at: [1, 0], after: ['trigger'], settings: { as: 'attention' } },
  { key: 'alert', type: 'act.slack', at: [2, 0], after: ['mark'],
    settings: { to: opsChannel, inThread: false, quietHours: 'send', note: '{agent} changed a production database: {title}' } },
  { key: 'destructive', type: 'logic.if', at: [3, -0.8], after: ['alert'],
    settings: { condition: { match: 'all', rules: [{ field: 'category', op: 'is', values: ['database_destructive'] }] } } },
  { key: 'email', type: 'act.email', at: [4.2, -0.8], after: [['destructive', 'true']], settings: { quietHours: 'send', note: 'Data was deleted or dropped: {title}' } },
  { key: 'wait', type: 'logic.wait', at: [3, 0.8], after: ['alert'], settings: { amount: 30, unit: 'minutes' } },
  { key: 'unreviewed', type: 'logic.filter', at: [4.2, 0.8], after: ['wait'],
    settings: { condition: { match: 'all', rules: [{ field: 'reviewed', op: 'is_not' }] } } },
  { key: 'remind', type: 'act.slack', at: [5.4, 0.8], after: ['unreviewed'],
    settings: { to: opsChannel, inThread: true, quietHours: 'send', format: 'short', note: 'Still not reviewed after 30 minutes.' } },
]);
const workflow = { id: 'wf-guard-db', name: 'Guard production database changes', enabled: true, definition, revision: 1, updatedAt: at('09:00') };

const snapshot = {
  user: { name: 'Maya Chen', login: 'maya@acme.example' },
  preferences: { timeFormat: '24h', dateFormat: 'system', weekStart: 'system', startPage: 'attention', afterReview: 'next', shortcuts: true, groupBy: 'day', density: 'comfortable' },
  views: [],
  actions: [], sessions: Object.values(sessions),
  machines: [{ id: 'machine-1', label: 'Maya’s MacBook', createdAt: at('08:00') - 864e5 * 30, lastSeenAt: now,
    collector: { version: '0.9.9', agents: ['claude', 'cursor', 'codex'], at: now } }],
  folders: [
    { id: 'folder-1', machineId: 'machine-1', path: '/Users/maya/acme/web', status: 'linked' },
    { id: 'folder-2', machineId: 'machine-1', path: '/Users/maya/acme/api', status: 'linked' },
  ],
  integrations: ['github', 'linear', 'slack', 'sentry', 'vercel', 'email'].map((provider) => ({
    provider,
    connected: true,
    lastSyncAt: now,
    ...(provider === 'slack'
      ? { slackAccount: { connected: true, userId: 'U0MAYA', name: 'Maya Chen', scopes: ['chat:write', 'channels:history', 'groups:history', 'im:history', 'mpim:history'] } }
      : {}),
  })),
  settings: { quietStart: '', quietEnd: '', overrides: [], claimChecks: false, workflowsMigrated: true, workflowSlack: opsChannel },
  activity: { total: 38, attention: 5, sessions: 9, partial: false, latest: at('09:42'), agents: { claude: at('09:42'), cursor: at('09:36'), codex: at('09:31') } },
  unread: { total: 38, attention: 5, partial: false },
};

const page1 = (page: unknown[]) => ({ page, isDone: true, continueCursor: 'fixture-end' });
const queries: Record<string, (args: Record<string, unknown>) => unknown> = {
  'system/config:config': () => ({ github: false, emailCodes: false, email: true, claimChecks: true, githubApp: false, siteUrl: base }),
  'system/config:ai': () => ({ claims: 'Claude Haiku', builder: 'Claude Haiku', problem: null }),
  'workspaces/manage:list': () => [{ id: 'personal', name: 'Personal' }, workspace],
  'workspaces/manage:snapshot': () => snapshot,
  'inbox/items:list': () => page1(items),
  'inbox/items:item': (args) => items.find(({ item }) => item.id === args.id) ?? null,
  'inbox/items:sessionTimeline': (args) => {
    const actions = timelines[String(args.id)] ?? [];
    return { actions, moreBefore: false, moreAfter: false };
  },
  'inbox/sessions:options': () => [],
  'inbox/sessions:selected': () => [],
  'claims/review:forAction': () => [],
  'workflows/manage:list': () => [{ id: workflow.id, name: workflow.name, enabled: true, updatedAt: workflow.updatedAt, steps: [], problems: 0 }],
  'workflows/manage:get': () => workflow,
  'workflows/runs:pending': () => [],
  'workflows/runs:search': () => page1([]),
  'workflows/builder:state': () => null,
  'workflows/builder:messages': () => page1([]),
  'workflows/builder:history': () => [],
};

const token = `eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.${Buffer.from(JSON.stringify({ sub: 'fixture-maya', iat: Math.floor(now / 1e3) - 60, exp: Math.floor(now / 1e3) + 86400 })).toString('base64url')}.fixture`;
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

    await page.goto(`${base}/inbox?workspace=${workspace.id}&item=slack-customers`);
    await page.getByText('In this session').first().waitFor({ timeout: 20000 });
    await settle(page, theme);
    await page.screenshot({ path: join(out, `reno-inbox-${theme}.png`), animations: 'disabled', scale: 'device' });

    await page.goto(`${base}/workflows/${workflow.id}?workspace=${workspace.id}`);
    await page.locator('.react-flow__node').first().waitFor({ timeout: 20000 });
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
