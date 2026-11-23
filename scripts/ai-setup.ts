// Asking for the AI that reads claims and runs Ask Reno, once, in a terminal. Used by `pnpm dev`.
import { createInterface } from 'node:readline/promises';
import { aiAddressProblem, aiModelProblem, defaultAiModels, type AiProvider } from '../packages/core/index';

/** Settings that mean an AI is already set up, by this prompt or by hand. */
const aiSettings = ['RENO_AI_PROVIDER', 'RENO_AI_KEY', 'ANTHROPIC_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY'];
export const hasAi = (existing: ReadonlySet<string>) => aiSettings.some((name) => existing.has(name));
export const aiHelp = 'See docs/self-hosting.md#ai, or set RENO_AI_PROVIDER and RENO_AI_KEY with `npx convex env set`.';

const choices: { provider: AiProvider; label: string }[] = [
  { provider: 'anthropic', label: 'Anthropic (Claude)' },
  { provider: 'google', label: 'Google (Gemini)' },
  { provider: 'openai', label: 'OpenAI' },
  { provider: 'compatible', label: 'Another OpenAI-compatible server (DeepSeek, OpenRouter, Groq, Ollama, …)' },
];

async function ask(question: string) {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await prompt.question(question)).trim(); } finally { prompt.close(); }
}

/** Reads a line without echoing it, for the key. Pasting works; Backspace deletes; Ctrl+C stops. */
function askHidden(question: string) {
  return new Promise<string>((resolve) => {
    const input = process.stdin;
    let value = '';
    process.stdout.write(question);
    const done = () => {
      input.off('data', read);
      input.setRawMode(false);
      input.pause();
      process.stdout.write('\n');
      resolve(value.trim());
    };
    const read = (chunk: string) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') return done();
        if (char === '\u0003') { input.setRawMode(false); process.stdout.write('\n'); process.exit(130); }
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else if (char >= ' ') value += char;
      }
    };
    input.setRawMode(true);
    input.setEncoding('utf8');
    input.resume();
    input.on('data', read);
  });
}

/** Asks until the answer passes `check`, up to three times. Undefined when the person gives up. */
async function askChecked(question: string, check: (value: string) => string | undefined, fallback?: string) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const value = await ask(question) || fallback || '';
    const problem = value ? check(value) : 'Enter a value.';
    if (!problem) return value;
    console.log(`  ${problem}`);
  }
}

/**
 * The AI settings to save, or null when the person skips. Only asks in an interactive terminal; Reno runs on this
 * machine, so local servers like Ollama on localhost are allowed.
 */
export async function askForAi(): Promise<Record<string, string> | null> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return null;
  console.log('\nReno uses an AI to check the claims agents make, and for Ask Reno. Which AI should it use?');
  choices.forEach(({ label }, index) => console.log(`  ${index + 1}. ${label}`));
  const picked = choices[Number(await ask('Choose 1–4, or press Enter to skip: ')) - 1];
  if (!picked) return null;
  const { provider } = picked;
  const settings: Record<string, string> = { RENO_AI_PROVIDER: provider };
  if (provider === 'compatible') {
    const address = await askChecked('Server address (for example https://api.deepseek.com/v1, or http://localhost:11434/v1 for Ollama): ',
      (value) => aiAddressProblem(value, { local: true }));
    if (!address) return null;
    settings.RENO_AI_BASE_URL = address;
  }
  const key = await askHidden(provider === 'compatible' ? 'API key (press Enter if the server needs none): ' : 'API key: ');
  if (!key && provider !== 'compatible') { console.log('  No key entered, so nothing was saved.'); return null; }
  if (key) settings.RENO_AI_KEY = key;
  const fallback = defaultAiModels[provider];
  const model = await askChecked(fallback ? `Model (press Enter for ${fallback}): ` : 'Model name, as your provider writes it: ',
    (value) => aiModelProblem(provider, value), fallback);
  if (!model) return null;
  if (model !== fallback) settings.RENO_AI_MODEL = model;
  return settings;
}
