import { httpRouter } from 'convex/server';
import { z } from 'zod';
import { httpAction } from './_generated/server';
import { internal } from './_generated/api';
import { agents, clean, redact } from '../packages/core/index';
import { captureSchema, ingestLimit } from '../packages/core/capture-schema';
import { folderCheck } from '../packages/core/folders';
import { randomToken, sha256 } from './model/crypto';
import { auth } from './auth';

const http = httpRouter();
auth.addHttpRoutes(http);

const readJson = (value: string): unknown => { try { return JSON.parse(value); } catch { return null; } };
const fail = (status: number) => new Response(null, { status });
const pairSchema = z.object({ code: z.string().regex(/^pair_[a-f0-9]{64}$/), label: z.string().min(1).max(80) });
const scopedCapture = z.object({ folderLinkId: folderCheck.shape.id, folderRevision: z.number().int().nonnegative(), capture: captureSchema });
// Collectors from 0.9.5 also say which version they are and which agents they set up, for the Link agents page.
const collector = z.object({
  version: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,6}$/), agents: z.array(z.enum(agents)).max(agents.length).transform((list) => [...new Set(list)].sort()),
});
const folderSync = z.object({
  revision: z.number().int().nonnegative().optional(), checks: z.array(folderCheck).max(100).default([]),
  // A malformed report is dropped, never a reason to refuse the folder sync.
  collector: collector.optional().catch(undefined),
});
function machineToken(request: Request) {
  const token = request.headers.get('Authorization')?.match(/^Bearer (reno_[a-f0-9]{64})$/)?.[1];
  return token ? sha256(token) : null;
}

http.route({
  path: '/pair', method: 'POST',
  handler: httpAction(async (ctx, request) => {
    const body = await request.text();
    if (body.length > 1024) return fail(413);
    const parsed = pairSchema.safeParse(readJson(body));
    if (!parsed.success) return fail(400);
    const { code, label } = parsed.data;
    if (request.headers.has('Authorization')) {
      const tokenHash = await machineToken(request);
      if (!tokenHash) return fail(401);
      const status = await ctx.runMutation(internal.capture.ingest.confirmPair, { codeHash: await sha256(code), tokenHash });
      return fail(status === 'paired' ? 204 : status === 'wrong-account' ? 409 : 401);
    }
    const token = randomToken('reno_');
    const linked = await ctx.runMutation(internal.capture.ingest.redeem, {
      codeHash: await sha256(code), tokenHash: await sha256(token), label: redact(label),
    });
    if (!linked) return fail(401);
    return Response.json({ token }, { headers: { 'Cache-Control': 'no-store' } });
  }),
});
http.route({
  path: '/machine/folders', method: 'POST',
  handler: httpAction(async (ctx, request) => {
    const tokenHash = await machineToken(request);
    if (!tokenHash) return fail(401);
    const body = await request.text();
    if (body.length > 16000) return fail(413);
    const payload = folderSync.safeParse(readJson(body));
    if (!payload.success) return fail(400);
    const routes = await ctx.runMutation(internal.capture.folders.sync, { tokenHash, ...payload.data });
    return routes ? Response.json(routes, { headers: { 'Cache-Control': 'no-store' } }) : fail(401);
  }),
});
http.route({
  path: '/ingest', method: 'POST',
  handler: httpAction(async (ctx, request) => {
    const tokenHash = await machineToken(request);
    if (!tokenHash) return fail(401);
    const raw = await request.text();
    if (raw.length > ingestLimit) return fail(413);
    const body = readJson(raw);
    const payload = scopedCapture.safeParse(body);
    if (!payload.success) return fail(captureSchema.safeParse(body).success ? 426 : 400);
    const { capture, folderLinkId, folderRevision } = payload.data;
    if (JSON.stringify(capture) !== JSON.stringify(clean(capture))) return fail(400);
    if (capture.at > Date.now() + 60_000 || capture.at < Date.now() - 7 * 86400_000) return fail(400);
    const saved = await ctx.runMutation(internal.capture.ingest.ingest, { tokenHash, capture, folderLinkId, folderRevision });
    // Too fast: the collector keeps the action queued and sends it again later (see capture/lib/ingestLimit.ts).
    if (typeof saved === 'object') {
      return new Response(null, { status: 429, headers: { 'Retry-After': String(Math.max(1, Math.ceil(saved.retryAfter / 1000))) } });
    }
    return fail(saved === 'accepted' ? 202 : saved === 'unlinked' ? 409 : saved === 'stale' ? 412 : 401);
  }),
});
http.route({
  path: '/machine/status', method: 'POST',
  handler: httpAction(async (ctx, request) => {
    const tokenHash = await machineToken(request);
    return fail(tokenHash && await ctx.runQuery(internal.capture.ingest.machineValid, { tokenHash }) ? 204 : 401);
  }),
});
http.route({
  path: '/machine/logout', method: 'POST',
  handler: httpAction(async (ctx, request) => {
    const tokenHash = await machineToken(request);
    if (!tokenHash) return fail(401);
    await ctx.runMutation(internal.capture.ingest.logout, { tokenHash });
    return fail(204);
  }),
});

export default http;
