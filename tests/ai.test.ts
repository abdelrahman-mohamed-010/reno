import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import { registerWorkflow } from './support/workflow-test';
import schema from '../convex/schema';
import { api, internal } from '../convex/_generated/api';
import { aiSetup, type AiConfig } from '../convex/model/ai';
import { AiError, aiFailure, aiWait, extractStatements, passingFailure, type ExtractionInput } from '../convex/claims/lib/reader';
import { retryDelays } from '../convex/claims/reading';
import { aiMonth, claimNotes, defaultSettings } from '../packages/core/index';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Only these settings, so a developer's own environment can't change the result. */
function only(settings: Record<string, string>) {
  for (const name of ['RENO_AI_PROVIDER', 'RENO_AI_KEY', 'RENO_AI_MODEL', 'RENO_AI_BASE_URL', 'RENO_BUILDER_MODEL', 'RENO_CLAIMS_MODEL',
    'RENO_GEMINI_MODEL', 'ANTHROPIC_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'RENO_AI_MONTHLY_CALLS']) vi.stubEnv(name, settings[name] ?? '');
}
const picked = (job: 'claims' | 'builder') => {
  const setup = aiSetup(job);
  return setup.ok ? { provider: setup.config.provider, model: setup.config.model, key: setup.config.keySetting } : setup.problem;
};

describe('which AI the server uses', () => {
  it('says what to set when there is no key', () => {
    only({});
    expect(picked('claims')).toMatch(/no AI key\. Set RENO_AI_PROVIDER and RENO_AI_KEY/);
    expect(picked('builder')).toMatch(/no AI key/);
  });
  it('keeps servers set up before RENO_AI_PROVIDER working, and runs Ask Reno on a Claude key too', () => {
    only({ ANTHROPIC_API_KEY: 'sk-ant-fixture' });
    expect(picked('claims')).toEqual({ provider: 'anthropic', model: 'claude-haiku-5-5', key: 'ANTHROPIC_API_KEY' });
    expect(picked('builder')).toEqual({ provider: 'anthropic', model: 'claude-haiku-5-5', key: 'ANTHROPIC_API_KEY' });
    only({ GOOGLE_GENERATIVE_AI_API_KEY: 'fixture', RENO_GEMINI_MODEL: 'gemini-x' });
    expect(picked('claims')).toEqual({ provider: 'google', model: 'gemini-x', key: 'GOOGLE_GENERATIVE_AI_API_KEY' });
    // With both keys, claims keep Claude and Ask Reno keeps Gemini, as before.
    only({ ANTHROPIC_API_KEY: 'sk-ant-fixture', GOOGLE_GENERATIVE_AI_API_KEY: 'fixture' });
    expect(picked('claims')).toMatchObject({ provider: 'anthropic' });
    expect(picked('builder')).toMatchObject({ provider: 'google', model: 'gemini-3.1-flash-lite' });
    only({ ANTHROPIC_API_KEY: 'sk-ant-fixture', RENO_CLAIMS_MODEL: 'gemini-x' });
    expect(picked('claims')).toBe('RENO_CLAIMS_MODEL is gemini-x, but GOOGLE_GENERATIVE_AI_API_KEY isn’t set.');
  });
  it('takes any provider through RENO_AI_PROVIDER, and says exactly what is missing', () => {
    only({ RENO_AI_PROVIDER: 'openai' });
    expect(picked('claims')).toBe('RENO_AI_PROVIDER is openai, but RENO_AI_KEY isn’t set.');
    only({ RENO_AI_PROVIDER: 'openai', RENO_AI_KEY: 'sk-fixture' });
    expect(picked('claims')).toBe('Set RENO_AI_MODEL to the model OpenAI should use.');
    only({ RENO_AI_PROVIDER: 'OpenAI', RENO_AI_KEY: 'sk-fixture', RENO_AI_MODEL: 'model-a', RENO_BUILDER_MODEL: 'model-b' });
    expect(picked('claims')).toEqual({ provider: 'openai', model: 'model-a', key: 'RENO_AI_KEY' });
    expect(picked('builder')).toEqual({ provider: 'openai', model: 'model-b', key: 'RENO_AI_KEY' });
    only({ RENO_AI_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'sk-ant-fixture' });
    expect(picked('claims')).toEqual({ provider: 'anthropic', model: 'claude-haiku-5-5', key: 'ANTHROPIC_API_KEY' });
    only({ RENO_AI_PROVIDER: 'mistral', RENO_AI_KEY: 'x' });
    expect(picked('claims')).toMatch(/RENO_AI_PROVIDER is “mistral”\. Use anthropic, google, openai or compatible/);
    only({ RENO_AI_PROVIDER: 'openai', RENO_AI_KEY: 'x', RENO_AI_MODEL: 'm', RENO_AI_BASE_URL: 'https://api.deepseek.com/v1' });
    expect(picked('claims')).toMatch(/only used with RENO_AI_PROVIDER=compatible/);
    only({ RENO_AI_PROVIDER: 'google', RENO_AI_KEY: 'x', RENO_AI_MODEL: 'gemini/../x' });
    expect(picked('claims')).toMatch(/^RENO_AI_MODEL: “gemini\/\.\.\/x” isn’t a model name/);
  });
  it('reaches OpenAI-compatible servers, with or without a key, only at addresses this backend can use', () => {
    only({ RENO_AI_PROVIDER: 'compatible', RENO_AI_MODEL: 'deepseek-chat' });
    expect(picked('claims')).toMatch(/Set RENO_AI_BASE_URL/);
    only({ RENO_AI_PROVIDER: 'compatible', RENO_AI_MODEL: 'deepseek-chat', RENO_AI_BASE_URL: 'https://api.deepseek.com/v1/', RENO_AI_KEY: 'sk-fixture' });
    const setup = aiSetup('claims');
    expect(setup.ok && setup.config).toMatchObject({ provider: 'compatible', baseUrl: 'https://api.deepseek.com/v1', key: 'sk-fixture' });
    // Ollama on this computer: fine for a local backend, out of reach for a hosted one.
    only({ RENO_AI_PROVIDER: 'compatible', RENO_AI_MODEL: 'llama3.1:8b', RENO_AI_BASE_URL: 'http://localhost:11434/v1' });
    vi.stubEnv('CONVEX_SITE_URL', 'https://happy-otter-123.convex.site');
    expect(picked('claims')).toMatch(/^RENO_AI_BASE_URL: .*public addresses/);
    vi.stubEnv('CONVEX_SITE_URL', 'http://127.0.0.1:3211');
    expect(picked('claims')).toEqual({ provider: 'compatible', model: 'llama3.1:8b', key: 'RENO_AI_KEY' });
  });
});

// ---------------------------------------------------------------------------------------------
// The requests each provider gets, through the AI SDK

const said = { statements: [{ kind: 'claim', quote: '#42 is merged', meaning: '#42 is merged', confidence: 0.9, checks: [{ name: 'pr.merged', repo: 'acme/web', pr: 42 }] }] };
const input: ExtractionInput = {
  source: 'Slack message', destination: '#eng', text: '#42 is merged.',
  session: { repo: 'acme/web', pullRequests: ['acme/web#42'], issues: [], sentryIssues: [] },
};
type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

function provider(reply: (sent: Sent, call: number) => Response) {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', vi.fn(async (target: string | URL | Request, init?: RequestInit) => {
    const url = target instanceof Request ? target.url : String(target);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const request = { url, headers, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> };
    sent.push(request);
    return reply(request, sent.length);
  }));
  return sent;
}
const chatReply = (content: string) => Response.json({
  id: 'chat-1', object: 'chat.completion', created: 1, model: 'm',
  choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
});
const config = (fields: Partial<AiConfig> & Pick<AiConfig, 'provider' | 'model'>): AiConfig => ({ key: 'fixture-key', keySetting: 'RENO_AI_KEY', modelSetting: 'RENO_AI_MODEL', ...fields });

describe('reading claims with each provider', () => {
  it('asks Claude for structured output at medium effort, with cached instructions', async () => {
    const sent = provider(() => Response.json({
      id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: JSON.stringify(said) }],
      stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 12, output_tokens: 7 },
    }));
    const result = await extractStatements(input, config({ provider: 'anthropic', model: 'claude-haiku-5-5' }));
    expect(result).toEqual({ statements: said.statements, inputTokens: 12, outputTokens: 7 });
    expect(sent[0].url).toBe('https://api.anthropic.com/v1/messages');
    expect(sent[0].headers['x-api-key']).toBe('fixture-key');
    expect(sent[0].body).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 16_000, output_config: { effort: 'medium', format: { type: 'json_schema' } } });
    expect(JSON.stringify(sent[0].body.system)).toContain('"cache_control":{"type":"ephemeral"}');
  });

  it('asks Gemini for its JSON schema, at temperature 0', async () => {
    const sent = provider(() => Response.json({
      candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(said) }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 7 },
    }));
    const result = await extractStatements(input, config({ provider: 'google', model: 'gemini-3.1-flash-lite' }));
    expect(result.statements).toEqual(said.statements);
    expect(sent[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent');
    expect(sent[0].headers['x-goog-api-key']).toBe('fixture-key');
    expect(sent[0].body).toMatchObject({ generationConfig: { temperature: 0, responseMimeType: 'application/json', responseJsonSchema: expect.any(Object) } });
  });

  it('asks OpenAI through Chat Completions with a non-strict schema, since Reno’s has optional fields', async () => {
    const sent = provider(() => chatReply(JSON.stringify(said)));
    const result = await extractStatements(input, config({ provider: 'openai', model: 'model-a' }));
    expect(result).toEqual({ statements: said.statements, inputTokens: 12, outputTokens: 7 });
    expect(sent[0].url).toBe('https://api.openai.com/v1/chat/completions');
    expect(sent[0].headers.authorization).toBe('Bearer fixture-key');
    expect(sent[0].body).toMatchObject({ model: 'model-a', response_format: { type: 'json_schema', json_schema: { strict: false } } });
  });

  it('reaches an OpenAI-compatible server at its address, without a key when it needs none', async () => {
    const sent = provider(() => chatReply(JSON.stringify(said)));
    const result = await extractStatements(input, config({ provider: 'compatible', model: 'llama3.1:8b', key: '', baseUrl: 'http://localhost:11434/v1' }));
    expect(result.statements).toEqual(said.statements);
    expect(sent[0].url).toBe('http://localhost:11434/v1/chat/completions');
    expect(sent[0].headers.authorization).toBeUndefined();
    expect(sent[0].body).toMatchObject({ model: 'llama3.1:8b', response_format: { type: 'json_schema', json_schema: { strict: false } } });
  });

  it('asks a server that refuses a schema for plain JSON in the same shape', async () => {
    const sent = provider((_, call) => call === 1
      ? Response.json({ error: { message: 'response_format json_schema is unavailable' } }, { status: 400 })
      : chatReply(JSON.stringify(said)));
    const result = await extractStatements(input, config({ provider: 'compatible', model: 'deepseek-chat', baseUrl: 'https://api.deepseek.com/v1' }));
    expect(result.statements).toEqual(said.statements);
    expect(sent).toHaveLength(2);
    expect(sent[1].body.response_format).toEqual({ type: 'json_object' });
    expect(JSON.stringify(sent[1].body.messages)).toContain('Answer with only a JSON object');
    expect(sent[1].headers.authorization).toBe('Bearer fixture-key');
  });

  it('turns provider failures into messages that name the setting to fix', async () => {
    const openai = config({ provider: 'openai', model: 'model-a' });
    const failure = async (reply: () => Response | Promise<Response>) => {
      provider(() => { throw new Error('unused'); });
      vi.stubGlobal('fetch', vi.fn(async () => reply()));
      try { await extractStatements(input, openai); return 'no error'; } catch (error) { return error; }
    };
    const rejected = await failure(() => Response.json({ error: { message: 'Incorrect API key provided: fixture-key' } }, { status: 401 }));
    expect(rejected).toBeInstanceOf(AiError);
    expect((rejected as AiError).detail).not.toContain('fixture-key');
    expect(aiFailure(rejected, openai)).toBe('Reno couldn’t read the claims: the AI key was rejected. Check RENO_AI_KEY.');
    const missing = await failure(() => Response.json({ error: { message: 'model not found' } }, { status: 404 }));
    expect(aiFailure(missing, openai)).toBe('Reno couldn’t read the claims: the AI model model-a wasn’t found. Check RENO_AI_MODEL.');
    const garbled = await failure(() => chatReply('not json at all'));
    expect(garbled).toMatchObject({ status: 502 });
    const down = await failure(() => { throw new TypeError('fetch failed'); });
    const local = config({ provider: 'compatible', model: 'llama3.1:8b', baseUrl: 'http://localhost:11434/v1' });
    expect(aiFailure(down, local)).toBe('Reno couldn’t read the claims: the AI server at localhost:11434 didn’t respond.');
  });

  it('waits out a busy, limited or unreachable AI for about a day, and says so honestly', () => {
    const gemini = config({ provider: 'google', model: 'gemini-3.1-flash-lite' });
    const busy = new AiError(503);
    expect(passingFailure(busy)).toBe(true);
    expect(passingFailure(new AiError(429))).toBe(true);
    expect(passingFailure(new TypeError('fetch failed'))).toBe(true);
    expect(passingFailure(new AiError(401))).toBe(false);
    expect(passingFailure(new AiError(404))).toBe(false);
    expect(aiWait(busy, gemini)).toBe('Google Gemini is busy right now');
    expect(aiWait(new AiError(429), gemini)).toBe('Google Gemini hit its rate limit');
    expect(aiFailure(busy, gemini, true)).toBe('Reno couldn’t read the claims: Google Gemini was too busy to answer, even after trying again for a day.');
    expect(aiFailure(new AiError(0), gemini)).toBe('Reno couldn’t read the claims: Google Gemini didn’t respond.');
    const hours = retryDelays.reduce((sum, delay) => sum + delay, 0) / 3_600_000;
    expect(hours).toBeGreaterThan(20);
    expect(hours).toBeLessThan(26);
  });
});

// ---------------------------------------------------------------------------------------------
// The limit, usage per workspace, and messages people see

async function setup() {
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  vi.stubEnv('SITE_URL', 'https://reno.example.com');
  const t = convexTest(schema, import.meta.glob('../convex/**/*.ts'));
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  registerWorkflow(t);
  const user = await t.run((ctx) => ctx.db.insert('users', { name: 'Sample Person' }));
  const account = t.withIdentity({ subject: user });
  const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
  await t.run((ctx) => ctx.db.insert('workspace', { userId: user, workspaceId, settings: { ...defaultSettings, claimChecks: true } }));
  const message = (id: string, fields: Record<string, unknown> = {}) => t.run((ctx) => ctx.db.insert('actions', {
    userId: user, workspaceId, id, sessionId: 'session-1', at: Date.now(), app: 'slack', type: 'message', title: 'Sent a message in #eng',
    destination: '#eng', tool: 'mcp__slack__send_message', result: 'ok', content: 'acme/web#42 is merged.', refs: { channel: 'C0FIXTURE01' }, ...fields,
  }));
  const note = async (id: string) => (await t.run((ctx) => ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', id)).unique()))?.claimNote;
  return { t, user, account, workspaceId, message, note };
}

describe('the monthly limit and usage', () => {
  it('counts each workspace’s calls on its own, and stops at the limit across all of them', async () => {
    only({ GOOGLE_GENERATIVE_AI_API_KEY: 'fixture', RENO_AI_MONTHLY_CALLS: '3' });
    const { t, user, account, workspaceId } = await setup();
    const other = await account.mutation(api.workspaces.manage.create, { name: 'Side project' });
    const reserve = (scope: { workspaceId?: typeof workspaceId }) => t.mutation(internal.claims.reading.reserveAi, { userId: user, ...scope });
    expect(await reserve({ workspaceId })).toEqual({ ok: true });
    expect(await reserve({ workspaceId })).toEqual({ ok: true });
    expect(await reserve({ workspaceId: other })).toEqual({ ok: true });
    expect(await reserve({})).toEqual({ ok: false, limit: 3 });
    await t.mutation(internal.claims.reading.recordAiUsage, { userId: user, workspaceId: other, inputTokens: 40, outputTokens: 9 });
    const rows = await t.run((ctx) => ctx.db.query('aiUsage').collect());
    expect(rows.map(({ workspaceId: where, calls, inputTokens, month }) => [where === workspaceId ? 'Acme' : 'Side project', calls, inputTokens, month]).sort())
      .toEqual([['Acme', 2, 0, aiMonth(Date.now())], ['Side project', 1, 40, aiMonth(Date.now())]]);
  });

  it('never stops with unlimited, and keeps the default limit when the setting is a typo', async () => {
    only({ GOOGLE_GENERATIVE_AI_API_KEY: 'fixture', RENO_AI_MONTHLY_CALLS: 'unlimited' });
    const { t, user, workspaceId } = await setup();
    await t.run((ctx) => ctx.db.insert('aiUsage', { userId: user, workspaceId, month: aiMonth(Date.now()), calls: 9_999_999, inputTokens: 0, outputTokens: 0 }));
    expect(await t.mutation(internal.claims.reading.reserveAi, { userId: user, workspaceId })).toEqual({ ok: true });
    vi.stubEnv('RENO_AI_MONTHLY_CALLS', '5k');
    expect(await t.mutation(internal.claims.reading.reserveAi, { userId: user, workspaceId })).toEqual({ ok: false, limit: 5_000 });
  });

  it('says on the message why it wasn’t read: no AI, or this month’s limit', async () => {
    only({});
    const { t, user, workspaceId, message, note } = await setup();
    await message('no-ai');
    await t.action(internal.claims.reading.extract, { userId: user, workspaceId, actionId: 'no-ai', attempt: 0 });
    expect(await note('no-ai')).toBe('Reno couldn’t read the claims: This Reno server has no AI key. Set RENO_AI_PROVIDER and RENO_AI_KEY on it (see Self-hosting → AI).');
    only({ GOOGLE_GENERATIVE_AI_API_KEY: 'fixture', RENO_AI_MONTHLY_CALLS: '1' });
    await t.run((ctx) => ctx.db.insert('aiUsage', { userId: user, workspaceId, month: aiMonth(Date.now()), calls: 1, inputTokens: 0, outputTokens: 0 }));
    await message('limit');
    await t.action(internal.claims.reading.extract, { userId: user, workspaceId, actionId: 'limit', attempt: 0 });
    expect(await note('limit')).toBe('Claim checks are paused until next month: this Reno server’s limit of 1 AI call a month was reached. Raise RENO_AI_MONTHLY_CALLS, or set it to unlimited.');
  });

  it('never leaves a message on “Checking…” once it can’t be read', async () => {
    vi.useFakeTimers();
    only({});
    const { t, workspaceId, message, note } = await setup();
    const stuck = Date.now() - 45 * 60_000;
    await message('no-key', { at: stuck, claimNote: claimNotes.checking });
    await t.mutation(internal.claims.reading.sweep, {});
    expect(await note('no-key')).toMatch(/^Reno couldn’t read the claims: This Reno server has no AI key/);
    // With an AI, but claim checks turned off since it was queued: the note goes.
    only({ GOOGLE_GENERATIVE_AI_API_KEY: 'fixture' });
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('workspace').collect()).find((item) => item.workspaceId === workspaceId)!;
      await ctx.db.patch('workspace', row._id, { settings: { ...row.settings, claimChecks: false } });
    });
    await message('turned-off', { at: stuck, claimNote: claimNotes.checking });
    await t.mutation(internal.claims.reading.sweep, {});
    expect(await note('turned-off')).toBeUndefined();
  });

  it('shows why a read waits and when it tries again, leaves it to its retry, and clears it once read', async () => {
    vi.useFakeTimers();
    only({ GOOGLE_GENERATIVE_AI_API_KEY: 'fixture' });
    const { t, user, workspaceId, message, note } = await setup();
    const row = () => t.run((ctx) => ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', 'busy')).unique());
    await message('busy', { at: Date.now() - 45 * 60_000, claimNote: claimNotes.checking });
    const at = Date.now() + 30 * 60_000;
    await t.mutation(internal.claims.reading.noteRetry, { userId: user, workspaceId, actionId: 'busy', at, reason: 'Google Gemini is busy right now' });
    expect((await row())?.claimRetry).toEqual({ at, reason: 'Google Gemini is busy right now' });
    await t.mutation(internal.claims.reading.sweep, {});
    expect(await note('busy')).toBe(claimNotes.checking);
    expect(await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())).toEqual([]);
    await t.mutation(internal.claims.reading.noteAction, { userId: user, workspaceId, actionId: 'busy', note: 'Reno couldn’t read the claims.' });
    expect((await row())?.claimRetry).toBeUndefined();
  });
});

describe('what the app shows', () => {
  it('names the AI in use to signed-in people only, and offers Ask Reno with a Claude key', async () => {
    only({ ANTHROPIC_API_KEY: 'sk-ant-fixture' });
    const { t, account, workspaceId } = await setup();
    expect(await account.query(api.system.config.ai, {})).toEqual({
      claims: 'Anthropic (claude-haiku-5-5)', builder: 'Anthropic (claude-haiku-5-5)', problem: null,
    });
    await expect(t.query(api.system.config.ai, {})).rejects.toThrow();
    const workflowId = await account.mutation(api.workflows.manage.create, { workspaceId });
    expect(await account.query(api.workflows.builder.state, { workspaceId, workflowId })).toMatchObject({ available: true });
    only({ RENO_AI_PROVIDER: 'compatible', RENO_AI_MODEL: 'deepseek-chat', RENO_AI_BASE_URL: 'https://api.deepseek.com/v1' });
    expect(await account.query(api.system.config.ai, {})).toEqual({ claims: 'deepseek-chat at api.deepseek.com', builder: 'deepseek-chat at api.deepseek.com', problem: null });
    only({});
    expect(await account.query(api.system.config.ai, {})).toMatchObject({ claims: null, builder: null, problem: expect.stringContaining('no AI key') });
    expect(await account.query(api.system.config.config, {})).toMatchObject({ claimChecks: false });
  });
});
