import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import { registerWorkflow } from './support/workflow-test';
import schema from '../convex/schema';
import { api } from '../convex/_generated/api';
import { pauseLabel, relatedTo } from '../apps/web/src/features/inbox/lib/timeline';
import type { Action } from '../packages/core/index';

afterEach(() => { vi.unstubAllEnvs(); });

const action = (id: string, fields: Partial<Action> = {}): Action => ({
  id, sessionId: 's', at: 0, app: 'github', type: 'comment', title: id, destination: '', tool: 'x', result: 'ok', refs: {}, ...fields,
});

describe('what the timeline links to the item', () => {
  const message = action('message', { app: 'slack', type: 'message', content: 'acme/api#142 is merged, and ACM-201 is done.', refs: { channel: 'C0ACMEENG01' } });
  it('links actions about a pull request, issue or channel the item is about, or names in its text', () => {
    expect(relatedTo(message, action('opened', { refs: { repo: 'acme/api', pr: 142 } }))).toBe(true);
    expect(relatedTo(message, action('ticket', { app: 'linear', refs: { issue: 'acm-201' } }))).toBe(true);
    expect(relatedTo(message, action('same-channel', { app: 'slack', refs: { channel: 'C0ACMEENG01' } }))).toBe(true);
    expect(relatedTo(message, action('other-repo', { refs: { repo: 'acme/web', pr: 142 } }))).toBe(false);
    expect(relatedTo(message, action('other-pr', { refs: { repo: 'acme/api', pr: 143 } }))).toBe(false);
    expect(relatedTo(message, message)).toBe(false);
  });
  it('takes a bare #number as the session’s pull request, and an item’s own pull request', () => {
    const bare = action('bare', { app: 'slack', content: 'Rebased #142 on main.' });
    expect(relatedTo(bare, action('merged', { refs: { repo: 'acme/api', pr: 142 } }))).toBe(true);
    const comment = action('comment', { refs: { repo: 'acme/api', pr: 142 } });
    expect(relatedTo(comment, action('review', { refs: { repo: 'Acme/API', pr: 142 } }))).toBe(true);
    expect(relatedTo(comment, action('push', { refs: { repo: 'acme/api' } }))).toBe(false);
  });
  it('says how long a pause was', () => {
    expect(pauseLabel(47 * 60_000)).toBe('47 min later');
    expect(pauseLabel(3 * 3_600_000)).toBe('3 h later');
    expect(pauseLabel(3 * 86_400_000)).toBe('3 days later');
  });
});

describe('the session timeline query', () => {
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
    await t.run(async (ctx) => {
      for (let n = 0; n < 90; n += 1) {
        await ctx.db.insert('actions', { userId: user, workspaceId, id: `a${n}`, sessionId: 'run', at: 1_000 + n, app: 'github', type: 'comment',
          title: `Action ${n}`, destination: '', tool: 'x', result: n === 1 ? 'error' : 'ok', refs: {}, content: n === 3 ? 'x'.repeat(900) : `secret text ${n}`, error: n === 1 ? 'boom' : undefined });
      }
      await ctx.db.insert('actions', { userId: user, workspaceId, id: 'other-run', sessionId: 'another', at: 1_050, app: 'slack', type: 'message', title: 'x', destination: '', tool: 'x', result: 'ok', refs: {} });
      await ctx.db.insert('actions', { userId: user, workspaceId: elsewhere, id: 'elsewhere', sessionId: 'run', at: 1_050, app: 'slack', type: 'message', title: 'x', destination: '', tool: 'x', result: 'ok', refs: {} });
      await ctx.db.insert('actions', { userId: other, workspaceId: undefined, id: 'theirs', sessionId: 'run', at: 1_050, app: 'slack', type: 'message', title: 'x', destination: '', tool: 'x', result: 'ok', refs: {} });
    });
    return { account, workspaceId, elsewhere };
  }

  it('loads 40 actions on each side of the item, in order, and says when there are more', async () => {
    const { account, workspaceId } = await setup();
    const middle = await account.query(api.inbox.items.sessionTimeline, { id: 'a45', workspaceId });
    expect(middle?.actions.map(({ id }) => id)).toEqual(Array.from({ length: 81 }, (_, n) => `a${n + 5}`));
    expect(middle).toMatchObject({ moreBefore: true, moreAfter: true });
    const start = await account.query(api.inbox.items.sessionTimeline, { id: 'a2', workspaceId });
    expect(start?.actions.map(({ id }) => id)).toEqual(Array.from({ length: 43 }, (_, n) => `a${n}`));
    expect(start).toMatchObject({ moreBefore: false, moreAfter: true });
  });

  it('keeps the start of each text for its card, and leaves out other sessions, other workspaces and other people', async () => {
    const { account, workspaceId, elsewhere } = await setup();
    const timeline = await account.query(api.inbox.items.sessionTimeline, { id: 'a2', workspaceId });
    expect(timeline?.actions.find(({ id }) => id === 'a3')?.content).toHaveLength(600);
    expect(timeline?.actions.find(({ id }) => id === 'a4')?.content).toBe('secret text 4');
    expect(timeline?.actions.find(({ id }) => id === 'a1')).toMatchObject({ result: 'error', title: 'Action 1', error: 'boom' });
    expect(timeline?.actions.map(({ id }) => id)).not.toContain('other-run');
    expect(timeline?.actions.map(({ id }) => id)).not.toContain('elsewhere');
    expect(await account.query(api.inbox.items.sessionTimeline, { id: 'a2', workspaceId: elsewhere })).toBeNull();
    expect(await account.query(api.inbox.items.sessionTimeline, { id: 'theirs', workspaceId: undefined })).toBeNull();
  });
});
