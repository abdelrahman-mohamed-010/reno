import { describe, expect, it } from 'vitest';
import { aiAddressProblem, aiBaseUrl, aiModelProblem, loopbackUrl, monthlyCallLimit } from './index';

describe('AI model names', () => {
  it('takes plain names everywhere, and : or / only where the name stays in the request body', () => {
    expect(aiModelProblem('anthropic', 'claude-haiku-5-5')).toBeUndefined();
    expect(aiModelProblem('google', 'gemini-3.1-flash-lite')).toBeUndefined();
    expect(aiModelProblem('compatible', 'llama3.1:8b')).toBeUndefined();
    expect(aiModelProblem('compatible', 'vendor/model-v3')).toBeUndefined();
    expect(aiModelProblem('openai', 'model-name')).toBeUndefined();
    expect(aiModelProblem('google', 'gemini/../../keys')).toMatch(/isn’t a model name/);
    expect(aiModelProblem('anthropic', 'claude:latest')).toMatch(/isn’t a model name/);
    expect(aiModelProblem('compatible', 'two words')).toMatch(/isn’t a model name/);
    expect(aiModelProblem('openai', 'x'.repeat(121))).toMatch(/isn’t a model name/);
  });
});

describe('OpenAI-compatible server addresses', () => {
  const hosted = (address: string) => aiAddressProblem(address, { local: false });
  it('lets a hosted Reno reach public https servers only', () => {
    expect(hosted('https://api.deepseek.com/v1')).toBeUndefined();
    expect(hosted('https://openrouter.ai/api/v1/')).toBeUndefined();
    expect(hosted('http://api.deepseek.com/v1')).toMatch(/https:\/\//);
    for (const address of [
      'https://localhost:11434/v1', 'https://127.0.0.1/v1', 'https://10.0.0.8/v1', 'https://172.20.1.1/v1', 'https://192.168.1.20/v1',
      'https://169.254.169.254/latest', 'https://100.64.0.1/v1', 'https://[::1]/v1', 'https://[::ffff:127.0.0.1]/v1', 'https://[fd00::1]/v1',
      'https://2130706433/v1', 'https://0x7f000001/v1', 'https://ollama/v1', 'https://gpu.internal/v1', 'https://box.local/v1',
    ]) expect(hosted(address), address).toMatch(/public addresses/);
  });
  it('lets a Reno on this machine reach this machine and its network, such as Ollama', () => {
    expect(aiAddressProblem('http://localhost:11434/v1', { local: true })).toBeUndefined();
    expect(aiAddressProblem('http://192.168.1.20:1234/v1', { local: true })).toBeUndefined();
  });
  it('refuses addresses that would hide a key or aren’t web addresses', () => {
    expect(hosted('https://user:secret@api.deepseek.com/v1')).toMatch(/user name and password/);
    expect(hosted('https://api.deepseek.com/v1?key=1')).toMatch(/\? and #/);
    expect(hosted('ftp://api.deepseek.com')).toMatch(/https:\/\//);
    expect(hosted('api.deepseek.com')).toMatch(/full address/);
  });
  it('knows a local backend by its own address, and trims the base address', () => {
    expect(loopbackUrl('http://127.0.0.1:3211')).toBe(true);
    expect(loopbackUrl('http://localhost:3211')).toBe(true);
    expect(loopbackUrl('https://happy-otter-123.convex.site')).toBe(false);
    expect(loopbackUrl(undefined)).toBe(false);
    expect(aiBaseUrl(' https://api.deepseek.com/v1// ')).toBe('https://api.deepseek.com/v1');
  });
});

describe('the monthly AI limit', () => {
  it('defaults to 5,000, takes a number or unlimited, and keeps the default when it can’t read the value', () => {
    expect(monthlyCallLimit(undefined)).toEqual({ limit: 5_000, invalid: false });
    expect(monthlyCallLimit('  ')).toEqual({ limit: 5_000, invalid: false });
    expect(monthlyCallLimit('20000')).toEqual({ limit: 20_000, invalid: false });
    expect(monthlyCallLimit(' Unlimited ')).toEqual({ limit: null, invalid: false });
    for (const typo of ['5k', '0', '-1', '1.5', '20,000', 'none']) expect(monthlyCallLimit(typo), typo).toEqual({ limit: 5_000, invalid: true });
  });
});
