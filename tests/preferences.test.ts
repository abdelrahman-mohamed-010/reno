import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import { registerWorkflow } from './support/workflow-test';
import schema from '../convex/schema';
import { api } from '../convex/_generated/api';
import { applyFormats, dateOf, dayTitle, fullWhenOf, timeOf, whenOf } from '../apps/web/src/lib/format';
import { defaultPreferences } from '../packages/core/index';

afterEach(() => { vi.unstubAllEnvs(); applyFormats(defaultPreferences); });

async function setup() {
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  const t = convexTest(schema, import.meta.glob('../convex/**/*.ts'));
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  registerWorkflow(t);
  const [user, other] = await t.run(async (ctx) => [
    await ctx.db.insert('users', { name: 'Sample Person', email: 'sample@example.com' }),
    await ctx.db.insert('users', { name: 'Other Person', email: 'other@example.com' }),
  ]);
  const account = t.withIdentity({ subject: user });
  const stranger = t.withIdentity({ subject: other });
  return { t, account, stranger, user };
}

describe('preferences', () => {
  it('start from the defaults, and a change keeps the other choices', async () => {
    const { account } = await setup();
    expect((await account.query(api.workspaces.manage.snapshot, {}))?.preferences).toEqual(defaultPreferences);
    await account.mutation(api.account.preferences.update, { timeFormat: '12h', dateFormat: 'iso' });
    await account.mutation(api.account.preferences.update, { groupBy: 'session', shortcuts: false });
    expect((await account.query(api.workspaces.manage.snapshot, {}))?.preferences).toEqual({
      ...defaultPreferences, timeFormat: '12h', dateFormat: 'iso', groupBy: 'session', shortcuts: false,
    });
  });

  it('belong to one person, apply in every workspace, and refuse values that don’t exist', async () => {
    const { account, stranger } = await setup();
    const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
    await account.mutation(api.account.preferences.update, { startPage: 'all' });
    expect((await account.query(api.workspaces.manage.snapshot, { workspaceId }))?.preferences.startPage).toBe('all');
    expect((await stranger.query(api.workspaces.manage.snapshot, {}))?.preferences.startPage).toBe('attention');
    // @ts-expect-error: not a time format
    await expect(account.mutation(api.account.preferences.update, { timeFormat: '36h' })).rejects.toThrow();
  });

  it('are removed with the account’s data', async () => {
    const { t, account, user } = await setup();
    await account.mutation(api.account.preferences.update, { weekStart: 'monday' });
    await account.mutation(api.account.data.deleteData, {});
    expect(await t.run((ctx) => ctx.db.query('preferences').withIndex('by_user', (q) => q.eq('userId', user)).unique())).toBeNull();
  });
});

describe('your name', () => {
  it('is saved tidy, and only your own', async () => {
    const { account, stranger } = await setup();
    await account.mutation(api.account.profile.rename, { name: '  Sam   Rivera ' });
    expect((await account.query(api.workspaces.manage.snapshot, {}))?.user?.name).toBe('Sam Rivera');
    expect((await stranger.query(api.workspaces.manage.snapshot, {}))?.user?.name).toBe('Other Person');
  });

  it('can’t be empty or too long', async () => {
    const { account } = await setup();
    await expect(account.mutation(api.account.profile.rename, { name: '   ' })).rejects.toThrow('Enter your name.');
    await expect(account.mutation(api.account.profile.rename, { name: 'x'.repeat(61) })).rejects.toThrow('Keep your name under 60 characters.');
  });
});

describe('dates and times follow the preferences', () => {
  const moment = new Date(2026, 10, 23, 14, 5).getTime();

  it('writes times in 24 or 12 hours', () => {
    applyFormats({ ...defaultPreferences, timeFormat: '24h' });
    expect(timeOf(moment)).toBe('14:05');
    applyFormats({ ...defaultPreferences, timeFormat: '12h' });
    expect(timeOf(moment)).toMatch(/^2:05\s?PM$/i);
  });

  it('writes dates month first, day first or as ISO, with the year when it matters', () => {
    applyFormats({ ...defaultPreferences, dateFormat: 'month' });
    expect(dateOf(moment)).toBe('Nov 23');
    applyFormats({ ...defaultPreferences, dateFormat: 'day' });
    expect(dateOf(moment)).toBe('23 Nov');
    expect(fullWhenOf(moment)).toBe('23 Nov 2026, 14:05');
    applyFormats({ ...defaultPreferences, dateFormat: 'iso' });
    expect(dateOf(moment)).toBe('2026-11-23');
    expect(fullWhenOf(moment)).toBe('2026-11-23, 14:05');
    expect(whenOf(moment, moment + 2 * 86_400_000)).toBe('2026-11-23, 14:05');
  });

  it('heads the inbox’s days as Today, Yesterday, then the weekday and date, never a bare number after a date', () => {
    applyFormats({ ...defaultPreferences, dateFormat: 'day' });
    expect(dayTitle(moment, moment + 60_000)).toBe('Today');
    expect(dayTitle(moment, moment + 86_400_000)).toBe('Yesterday');
    expect(dayTitle(moment, moment + 2 * 86_400_000)).toBe('Mon, 23 Nov');
    applyFormats({ ...defaultPreferences, dateFormat: 'month' });
    expect(dayTitle(moment, moment + 3 * 86_400_000)).toBe('Mon, Nov 23');
  });
});
