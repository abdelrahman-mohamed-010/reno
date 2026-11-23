import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import { registerWorkflow } from './support/workflow-test';
import schema from '../convex/schema';
import { api } from '../convex/_generated/api';

afterEach(() => { vi.unstubAllEnvs(); });

async function setup() {
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  const t = convexTest(schema, import.meta.glob('../convex/**/*.ts'));
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  registerWorkflow(t);
  const [user, other] = await t.run(async (ctx) => [
    await ctx.db.insert('users', { name: 'Sample Person' }), await ctx.db.insert('users', { name: 'Other Person' }),
  ]);
  const account = t.withIdentity({ subject: user });
  const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
  const elsewhere = await account.mutation(api.workspaces.manage.create, { name: 'Side project' });
  const row = (id: string, at: number, fields: Record<string, unknown> = {}) => ({ userId: user, workspaceId, id, sessionId: 'run', at, app: 'github' as const,
    type: 'comment', title: id, destination: '', tool: 'x', result: 'ok' as const, refs: {}, ...fields });
  await t.run(async (ctx) => {
    await ctx.db.insert('actions', row('Opened pull request #142', 1, {}));
    await ctx.db.insert('actions', row('Sent a message in #eng', 2, { app: 'slack', content: 'The billing page is merged and live on staging.' }));
    await ctx.db.insert('actions', row('Billing fix pushed', 3));
    await ctx.db.insert('actions', { ...row('Billing elsewhere', 4), workspaceId: elsewhere });
    await ctx.db.insert('actions', { ...row('Billing of someone else', 5), userId: other, workspaceId: undefined });
    await ctx.db.insert('sessions', { userId: user, workspaceId, id: 'run', repo: 'acme/web', branch: 'feat/billing-page', startedAt: 1 });
  });
  return { account, workspaceId };
}

describe('the command menu search', () => {
  it('finds actions by title, text and session branch, titles that start with the term first', async () => {
    const { account, workspaceId } = await setup();
    const result = await account.query(api.inbox.items.quickSearch, { workspaceId, term: 'Billing' });
    expect(result.actions.map(({ id }) => id)).toEqual(['Billing fix pushed', 'Sent a message in #eng', 'Opened pull request #142']);
    expect(result.actions[1]).toMatchObject({ snippet: 'The billing page is merged and live on staging.' });
    expect(result.actions[1]).not.toHaveProperty('content', expect.anything());
    expect(result.sessions).toEqual([{ id: 'run', branch: 'feat/billing-page', repo: 'acme/web', folder: undefined, startedAt: 1 }]);
  });

  it('ignores one-letter terms, other workspaces and other people', async () => {
    const { account, workspaceId } = await setup();
    expect(await account.query(api.inbox.items.quickSearch, { workspaceId, term: 'b' })).toEqual({ actions: [], sessions: [], more: false });
    const result = await account.query(api.inbox.items.quickSearch, { workspaceId, term: 'elsewhere' });
    expect(result.actions).toEqual([]);
    expect((await account.query(api.inbox.items.quickSearch, { workspaceId, term: 'someone' })).actions).toEqual([]);
  });
});
