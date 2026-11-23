// The AI providers a Reno server can use, and the checks on its settings. See docs/self-hosting.md#ai.

export const aiProviders = ['anthropic', 'google', 'openai', 'compatible'] as const;
export type AiProvider = typeof aiProviders[number];
export const aiProviderNames: Record<AiProvider, string> = {
  anthropic: 'Anthropic', google: 'Google Gemini', openai: 'OpenAI', compatible: 'an OpenAI-compatible server',
};
/** Models Reno is tuned for. OpenAI and other servers have no safe default, so the server names one. */
export const defaultAiModels: Partial<Record<AiProvider, string>> = { anthropic: 'claude-haiku-5-5', google: 'gemini-3.1-flash-lite' };
export const isAiProvider = (value: string): value is AiProvider => (aiProviders as readonly string[]).includes(value);

/** Why a model name can't be used, or undefined. Anthropic's and Google's go into request paths, so they allow fewer characters. */
export function aiModelProblem(provider: AiProvider, model: string): string | undefined {
  const strict = provider === 'google' || provider === 'anthropic';
  if (strict ? !/^[\w.-]{1,80}$/.test(model) : !/^[\w.:/-]{1,120}$/.test(model)) {
    return `“${model.slice(0, 40)}” isn’t a model name Reno can use. Use letters, numbers, dots and dashes${strict ? '' : ', and : or / for names like llama3.1:8b'}.`;
  }
}

const loopbackHost = (host: string) => host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\./.test(host);

/** IPv4 and IPv6 literals only reachable from inside a network: private, loopback, link-local, shared, reserved. */
function privateAddress(host: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)?.slice(1).map(Number);
  if (v4) {
    const [a, b] = v4;
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (!host.includes(':')) return false;
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host)?.slice(1).map((part) => parseInt(part, 16))
    .flatMap((word) => [word >> 8, word & 255]).join('.');
  if (mapped) return privateAddress(mapped);
  return host === '::' || host === '::1' || /^f[cd]/i.test(host) || /^fe[89ab]/i.test(host);
}

/** Whether an address is this machine. */
export function loopbackUrl(raw: string | undefined) {
  if (!raw) return false;
  try { return loopbackHost(new URL(raw).hostname.toLowerCase().replace(/^\[|\]$/g, '')); } catch { return false; }
}

/**
 * Why an OpenAI-compatible server's address can't be used, or undefined. A Reno backend running on this machine
 * (`local`, as with `pnpm dev`) reaches whatever this machine can, such as Ollama on localhost. A hosted backend only
 * reaches public https servers: an address on your own network is out of its reach.
 */
export function aiAddressProblem(raw: string, { local }: { local: boolean }): string | undefined {
  let url: URL;
  try { url = new URL(raw); } catch { return 'Use the server’s full address, like https://api.deepseek.com/v1.'; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'Use an address that starts with https://.';
  if (url.username || url.password) return 'Leave the user name and password out of the address. Put the key in RENO_AI_KEY.';
  if (url.search || url.hash) return 'Leave ? and # out of the address.';
  if (local) return undefined;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (loopbackHost(host) || privateAddress(host) || /\.(?:local|internal|localdomain|home\.arpa)$/.test(host) || (!host.includes('.') && !host.includes(':'))) {
    return 'This Reno server can only reach public addresses. A server on your own computer or network, like Ollama, works when Reno runs on that machine.';
  }
  if (url.protocol !== 'https:') return 'Use an address that starts with https://. Plain http only works when Reno runs on the same machine.';
}

/** The base address without a trailing slash, as the provider clients expect. */
export const aiBaseUrl = (raw: string) => raw.trim().replace(/\/+$/, '');

export const defaultMonthlyCalls = 5_000;

/**
 * The monthly limit on AI calls per person: a number, "unlimited", or the default when unset. A value Reno can't read
 * falls back to the default (and is reported), so a typo never removes the limit.
 */
export function monthlyCallLimit(raw: string | undefined): { limit: number | null; invalid: boolean } {
  const value = raw?.trim().toLowerCase();
  if (!value) return { limit: defaultMonthlyCalls, invalid: false };
  if (value === 'unlimited') return { limit: null, invalid: false };
  if (/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 10_000_000) return { limit: Number(value), invalid: false };
  return { limit: defaultMonthlyCalls, invalid: true };
}

/** The month AI usage counts in, in UTC: "2026-11". */
export const aiMonth = (at: number) => new Date(at).toISOString().slice(0, 7);
