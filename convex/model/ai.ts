// The AI this Reno server uses to read claims and build workflows: the provider, model and key from its settings,
// the AI SDK model for them, and the monthly limit. Shared by claims/ and workflows/. See docs/self-hosting.md#ai.
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModelV4 } from '@ai-sdk/provider';
import { env } from '../_generated/server';
import {
  aiAddressProblem, aiBaseUrl, aiModelProblem, aiProviderNames, defaultAiModels, isAiProvider, loopbackUrl, monthlyCallLimit, type AiProvider,
} from '../../packages/core/index';
import { providerFetch } from '../integrations/providers/http';

export type AiJob = 'claims' | 'builder';
export type AiConfig = {
  provider: AiProvider; model: string; key: string; baseUrl?: string;
  /** The settings to name when the key or the model is the problem. */
  keySetting: string; modelSetting: string;
};
export type AiSetup = { ok: true; config: AiConfig } | { ok: false; problem: string };

const anthropicKey = 'ANTHROPIC_API_KEY';
const googleKey = 'GOOGLE_GENERATIVE_AI_API_KEY';
const noKey: AiSetup = { ok: false, problem: 'This Reno server has no AI key. Set RENO_AI_PROVIDER and RENO_AI_KEY on it (see Self-hosting → AI).' };
const set = (value: string | undefined) => value?.trim() || undefined;

/** The AI for a job, from the server's settings, or what's missing in words that say how to fix it. */
export function aiSetup(job: AiJob): AiSetup {
  const provider = set(env.RENO_AI_PROVIDER)?.toLowerCase();
  const setup = provider ? chosen(provider, job) : earlier(job);
  if (!setup.ok) return setup;
  const problem = aiModelProblem(setup.config.provider, setup.config.model);
  return problem ? { ok: false, problem: `${setup.config.modelSetting}: ${problem}` } : setup;
}

function chosen(provider: string, job: AiJob): AiSetup {
  if (!isAiProvider(provider)) return { ok: false, problem: `RENO_AI_PROVIDER is “${provider.slice(0, 30)}”. Use anthropic, google, openai or compatible.` };
  // The provider's own key variable still works, so switching to RENO_AI_PROVIDER doesn't mean moving the key.
  const ownKey = provider === 'anthropic' ? anthropicKey : provider === 'google' ? googleKey : undefined;
  const key = set(env.RENO_AI_KEY) ?? (ownKey && set(env[ownKey])) ?? '';
  const keySetting = !set(env.RENO_AI_KEY) && ownKey && set(env[ownKey]) ? ownKey : 'RENO_AI_KEY';
  // A local server such as Ollama needs no key.
  if (!key && provider !== 'compatible') return { ok: false, problem: `RENO_AI_PROVIDER is ${provider}, but RENO_AI_KEY isn’t set.` };
  const builderModel = job === 'builder' ? set(env.RENO_BUILDER_MODEL) : undefined;
  const model = builderModel ?? set(env.RENO_AI_MODEL) ?? defaultAiModels[provider];
  if (!model) return { ok: false, problem: `Set RENO_AI_MODEL to the model ${provider === 'openai' ? 'OpenAI' : 'the server'} should use.` };
  const base = set(env.RENO_AI_BASE_URL);
  if (provider !== 'compatible') {
    if (base) return { ok: false, problem: 'RENO_AI_BASE_URL is only used with RENO_AI_PROVIDER=compatible. Remove it, or change the provider.' };
    return { ok: true, config: { provider, model, key, keySetting, modelSetting: builderModel ? 'RENO_BUILDER_MODEL' : 'RENO_AI_MODEL' } };
  }
  if (!base) return { ok: false, problem: 'Set RENO_AI_BASE_URL to the server’s address, like https://api.deepseek.com/v1.' };
  const problem = aiAddressProblem(base, { local: loopbackUrl(env.CONVEX_SITE_URL) });
  if (problem) return { ok: false, problem: `RENO_AI_BASE_URL: ${problem}` };
  return { ok: true, config: { provider, model, key, baseUrl: aiBaseUrl(base), keySetting, modelSetting: builderModel ? 'RENO_BUILDER_MODEL' : 'RENO_AI_MODEL' } };
}

/**
 * Servers set up before RENO_AI_PROVIDER. Claims: Claude when ANTHROPIC_API_KEY is set, otherwise Gemini; a claude-*
 * or gemini-* RENO_CLAIMS_MODEL picks the provider. Ask Reno: Gemini when its key is set (as before), otherwise Claude.
 */
function earlier(job: AiJob): AiSetup {
  const anthropic = set(env.ANTHROPIC_API_KEY);
  const google = set(env.GOOGLE_GENERATIVE_AI_API_KEY);
  if (!anthropic && !google) return noKey;
  const named = set(job === 'claims' ? env.RENO_CLAIMS_MODEL : env.RENO_BUILDER_MODEL);
  const modelSetting = job === 'claims' ? 'RENO_CLAIMS_MODEL' : 'RENO_BUILDER_MODEL';
  const geminiModel = set(env.RENO_GEMINI_MODEL) ?? defaultAiModels.google!;
  const provider: AiProvider = named ? (/^claude-/i.test(named) ? 'anthropic' : 'google')
    : job === 'claims' ? (anthropic ? 'anthropic' : 'google') : (google ? 'google' : 'anthropic');
  const key = provider === 'anthropic' ? anthropic : google;
  const keySetting = provider === 'anthropic' ? anthropicKey : googleKey;
  if (!key) return { ok: false, problem: `${modelSetting} is ${named}, but ${keySetting} isn’t set.` };
  const claimsClaude = set(env.RENO_CLAIMS_MODEL);
  const model = named ?? (provider === 'google' ? geminiModel : claimsClaude && /^claude-/i.test(claimsClaude) ? claimsClaude : defaultAiModels.anthropic!);
  return { ok: true, config: { provider, model, key, keySetting, modelSetting: named || provider === 'anthropic' ? modelSetting : 'RENO_GEMINI_MODEL' } };
}

/** "Anthropic (claude-haiku-5-5)", or the model and host of an OpenAI-compatible server, for the app to show. */
export function aiLabel(config: AiConfig) {
  if (config.provider !== 'compatible') return `${aiProviderNames[config.provider]} (${config.model})`;
  return `${config.model} at ${new URL(config.baseUrl!).host}`;
}

/**
 * The AI SDK model. `jsonMode` asks an OpenAI-compatible server for plain JSON instead of JSON that follows a schema,
 * for servers that don't support schemas (claims/lib/reader.ts falls back to it).
 */
export function languageModel(config: AiConfig, { jsonMode = false } = {}): LanguageModelV4 {
  const { provider, model, key, baseUrl } = config;
  switch (provider) {
    case 'anthropic': return createAnthropic({ apiKey: key, fetch: providerFetch })(model);
    case 'google': return createGoogleGenerativeAI({ apiKey: key, fetch: providerFetch })(model);
    // Chat Completions, the request every OpenAI-compatible server also takes.
    case 'openai': return createOpenAI({ apiKey: key, fetch: providerFetch }).chat(model);
    case 'compatible':
      return createOpenAICompatible({ name: 'compatible', baseURL: baseUrl!, apiKey: key || undefined, fetch: providerFetch, supportsStructuredOutputs: !jsonMode })
        .chatModel(model);
  }
}

let reportedLimit = false;
/** AI calls per person per month, or null for unlimited (RENO_AI_MONTHLY_CALLS). */
export function aiMonthlyLimit() {
  const { limit, invalid } = monthlyCallLimit(env.RENO_AI_MONTHLY_CALLS);
  if (invalid && !reportedLimit) {
    reportedLimit = true;
    console.warn(`RENO_AI_MONTHLY_CALLS is “${env.RENO_AI_MONTHLY_CALLS?.slice(0, 20)}”, which isn’t a number or “unlimited”. Using ${limit} calls a month.`);
  }
  return limit;
}

/** What to say when the month's AI calls are used up. */
export const limitReached = (limit: number) =>
  `this Reno server’s limit of ${limit.toLocaleString('en-US')} AI call${limit === 1 ? '' : 's'} a month was reached. Raise RENO_AI_MONTHLY_CALLS, or set it to unlimited`;
