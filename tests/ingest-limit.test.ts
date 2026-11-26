import { describe, expect, it } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import { registerWorkflow } from './support/workflow-test';
import schema from '../convex/schema';
import { api, internal } from '../convex/_generated/api';
import { sha256 } from '../convex/model/crypto';
import { contentLimit, ingestLimit, type Capture } from '../packages/core/capture-schema';
import { deliver } from '../packages/cli/ingest';

const token = `reno_${'0a'.repeat(32)}`;

/** A linked device and folder, and a way to send `/ingest` what the collector sends. */
async function setup() {
  const t = convexTest(schema, import.meta.glob('../convex/**/*.ts'));
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  registerWorkflow(t);
  const tokenHash = await sha256(token);
  const { user, machineId } = await t.run(async (ctx) => {
    const user = await ctx.db.insert('users', { name: 'Test user' });
    const machineId = await ctx.db.insert('machines', { userId: user, label: 'Test machine', tokenHash, createdAt: Date.now() });
    return { user, machineId };
  });
  const folderLinkId = await t.withIdentity({ subject: user }).mutation(api.capture.folders.link, { machineId, path: '/fixture/web' });
  const before = await t.mutation(internal.capture.folders.sync, { tokenHash, checks: [] });
  const routes = await t.mutation(internal.capture.folders.sync, { tokenHash, revision: before?.revision, checks: [{ id: folderLinkId, status: 'linked' }] });
  if (!routes) throw new Error('Expected a linked device');
  const at = Math.max(Date.now(), (await t.run((ctx) => ctx.db.get('folderLinks', folderLinkId)))!.createdAt + 1);
  const body = (capture: Capture) => JSON.stringify({ folderLinkId, folderRevision: routes.revision, capture });
  const post = (raw: string) => t.fetch('/ingest', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: raw });
  const message = (id: string, content: string): Capture => ({
    id, sessionId: 'session-1', at, kind: 'tool', tool: 'mcp__claude_ai_Slack__slack_send_message', result: 'ok', destination: 'C0FIXTURE01',
    content, refs: { channel: 'C0FIXTURE01', messageId: '1795000000.000200' },
  });
  const saved = () => t.run((ctx) => ctx.db.query('actions').collect());
  return { body, post, message, saved };
}

describe('/ingest takes the longest message the collector keeps', () => {
  it('accepts a full-length message whose JSON is over 40,000 characters', async () => {
    const { body, post, message, saved } = await setup();
    const raw = body(message('long', '"\n'.repeat(contentLimit / 2)));
    expect(raw.length).toBeGreaterThan(40_000);
    expect((await post(raw)).status).toBe(202);
    expect((await saved())[0].content).toHaveLength(contentLimit);
  });

  it('refuses a body over the cap as too large', async () => {
    const { post } = await setup();
    expect((await post(' '.repeat(ingestLimit + 1))).status).toBe(413);
    expect((await post(' '.repeat(ingestLimit))).status).toBe(400);
  });

  it('keeps a long message an older server refuses, shortened', async () => {
    const { body, post, message, saved } = await setup();
    const statuses: number[] = [];
    // Collectors still meet servers that take 16,000 characters until those update.
    const olderServer = async (capture: Capture) => {
      const raw = body(capture);
      const reply = raw.length > 16_000 ? new Response(null, { status: 413 }) : await post(raw);
      statuses.push(reply.status);
      return reply;
    };
    expect(await deliver(olderServer, message('older', 'The release notes for #24, in full. '.repeat(500).slice(0, 18_000)))).toBe('done');
    expect(statuses).toEqual([413, 202]);
    expect((await saved())[0].content).toMatch(/^The release notes for #24, in full\..*… \[shortened by Reno: the full text was 18,000 characters\]$/s);
  });
});
