import { describe, expect, it, vi } from 'vitest';
import { captureSchema, contentLimit, ingestLimit, type Capture } from '../core/capture-schema';
import { clean } from '../core/index';
import { deliver, ingestTries, shortenText } from './ingest';

const message = (content?: string, error?: string): Capture => ({
  id: 'call-1', sessionId: 'session-1', at: 1_795_000_000_000, kind: 'tool', tool: 'mcp__claude_ai_Slack__slack_send_message',
  result: error ? 'error' : 'ok', destination: 'C0FIXTURE01', refs: { channel: 'C0FIXTURE01', messageId: '1795000000.000200' },
  ...content !== undefined && { content }, ...error !== undefined && { error },
});
const reply = (status: number) => ({ ok: status >= 200 && status < 300, status });
/** A server that refuses bodies over `limit` characters, as `/ingest` does; the old one took 16,000. */
const server = (limit: number) => vi.fn(async (capture: Capture) =>
  reply(JSON.stringify({ folderLinkId: 'folder-1', folderRevision: 3, capture }).length > limit ? 413 : 202));

describe('collector: long messages are never dropped', () => {
  it('sends a long message whole to a current server, even when JSON escapes every character', async () => {
    const send = server(ingestLimit);
    expect(await deliver(send, message('"\n'.repeat(contentLimit / 2)))).toBe('done');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('shortens the text for an older server and keeps the item', async () => {
    const send = server(16_000);
    const text = 'Checkout retries run for saved carts only. '.repeat(420).slice(0, 18_000);
    expect(await deliver(send, message(text))).toBe('done');
    expect(send).toHaveBeenCalledTimes(2);
    const sent = send.mock.calls[1][0];
    expect(sent.content).toBe(`${text.slice(0, 9_000).trimEnd()}… [shortened by Reno: the full text was 18,000 characters]`);
    expect(captureSchema.parse(sent)).toEqual(sent);
  });

  it('sends the item without its text when the shortened text is still too large', async () => {
    const send = server(16_000);
    // Quotes and line breaks double in JSON, so half of this is still over 16,000 characters.
    expect(await deliver(send, message('"\n'.repeat(contentLimit / 2), 'x'.repeat(500)))).toBe('done');
    expect(send).toHaveBeenCalledTimes(3);
    const [first, second, third] = send.mock.calls.map(([capture]) => capture);
    expect(first.content).toHaveLength(contentLimit);
    expect(second.content).toMatch(/… \[shortened by Reno: the full text was 20,000 characters\]$/);
    expect(second.error).toMatch(/^x{250}… \[shortened by Reno: the full text was 500 characters\]$/);
    expect(third).not.toHaveProperty('content');
    expect(third).not.toHaveProperty('error');
    expect(third).toMatchObject({ id: 'call-1', result: 'error', refs: { channel: 'C0FIXTURE01' } });
  });

  it('leaves the queue only after every try was refused as too large', async () => {
    const send = vi.fn(async () => reply(413));
    expect(await deliver(send, message('A long reply.'.repeat(1_000)))).toBe('done');
    expect(send).toHaveBeenCalledTimes(3);
    // With no text to shorten, there is only one try.
    const bare = vi.fn(async () => reply(413));
    expect(await deliver(bare, message())).toBe('done');
    expect(bare).toHaveBeenCalledTimes(1);
  });

  it('still tries without the text when the server refuses the shortened text', async () => {
    const send = vi.fn().mockResolvedValueOnce(reply(413)).mockResolvedValueOnce(reply(400)).mockResolvedValueOnce(reply(202));
    expect(await deliver(send, message('A long reply.'.repeat(1_000)))).toBe('done');
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2][0]).not.toHaveProperty('content');
  });

  it('keeps the item queued when the server is down or busy, and stops when the link is revoked', async () => {
    const down = vi.fn().mockResolvedValueOnce(reply(413)).mockRejectedValueOnce(new Error('fetch failed'));
    await expect(deliver(down, message('A long reply.'.repeat(1_000)))).rejects.toThrow('fetch failed');
    expect(down).toHaveBeenCalledTimes(2);
    expect(await deliver(vi.fn().mockResolvedValueOnce(reply(413)).mockResolvedValueOnce(reply(503)), message('A long reply.'.repeat(1_000)))).toBe('later');
    expect(await deliver(vi.fn(async () => reply(412)), message('Hi'))).toBe('later');
    expect(await deliver(vi.fn(async () => reply(401)), message('Hi'))).toBe('revoked');
    expect(await deliver(vi.fn(async () => reply(400)), message('Hi'))).toBe('done');
    expect(await deliver(vi.fn(async () => reply(409)), message('Hi'))).toBe('done');
  });

  it('keeps the item queued when the server says to slow down, without shortening it', async () => {
    const limited = vi.fn(async () => reply(429));
    expect(await deliver(limited, message('A long reply.'.repeat(1_000)))).toBe('later');
    expect(limited).toHaveBeenCalledTimes(1);
  });
});

describe('collector: shortening text', () => {
  it('never cuts inside a surrogate pair', () => {
    // 200 code units: the cut at 100 would split the emoji's pair, so it falls before the emoji.
    const cut = shortenText(`${'a'.repeat(99)}😀${'b'.repeat(99)}`);
    expect(cut).toBe(`${'a'.repeat(99)}… [shortened by Reno: the full text was 199 characters]`);
    expect(cut).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
  });

  it('leaves short text alone, where shortening would only add the note', () => {
    const full = message('Merged #24.', 'The tool reported an error.');
    expect(shortenText('The tool reported an error.')).toBe('The tool reported an error.');
    expect(ingestTries(full)).toEqual([full, { ...full, content: undefined, error: undefined }]);
  });

  it('keeps the shortened text as Reno stores it, so the server accepts it', () => {
    // Cut right after "auth_token:", the note would read as its value. The collector redacts that the way the server
    // checks it, instead of sending text the server refuses.
    const text = `${'x'.repeat(87)} auth_token: , see the setup notes.`.padEnd(200, ' ');
    expect(clean(text)).toBe(text);
    const [, shortened] = ingestTries(message(text));
    expect(shortened.content).toBe(`${'x'.repeat(87)} [redacted] [shortened by Reno: the full text was 200 characters]`);
    expect(clean(shortened)).toEqual(shortened);
  });
});
