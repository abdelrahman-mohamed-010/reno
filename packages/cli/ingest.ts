// Sending one queued capture to Reno. A record is never dropped only because its text is long.
import { clean } from '../core/index';
import type { Capture } from '../core/capture-schema';

export type Reply = { ok: boolean; status: number };
/** done: delivered, or refused for good, so it leaves the queue. later: keep it and try again. revoked: the link is gone. */
export type Delivery = 'done' | 'later' | 'revoked';

/** The first half of `value`, never ending inside a surrogate pair, with a note that says how long the full text was. */
export function shortenText(value: string) {
  let end = Math.floor(value.length / 2);
  const last = value.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  const length = [...value].length.toLocaleString('en-US');
  const shortened = `${value.slice(0, end).trimEnd()}… [shortened by Reno: the full text was ${length} characters]`;
  return shortened.length < value.length ? shortened : value;
}

/** What to send, in order: the capture as it is, then with its text cut in half, then without its text. */
export function ingestTries(capture: Capture): Capture[] {
  const shortened = clean({
    ...capture,
    ...capture.content !== undefined && { content: shortenText(capture.content) },
    ...capture.error !== undefined && { error: shortenText(capture.error) },
  });
  const withoutText = { ...capture };
  delete withoutText.content;
  delete withoutText.error;
  const tries = [capture, shortened, withoutText];
  const seen = new Set<string>();
  return tries.filter((attempt) => {
    const key = JSON.stringify(attempt);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Sends a capture. A 413 means the body is too large for this server (older servers take 16,000 characters), so the
 * text is shortened, then left out; the capture leaves the queue unsent only when even that is refused. A network
 * error throws, and the queue keeps the capture for a later attempt.
 */
export async function deliver(send: (capture: Capture) => Promise<Reply>, capture: Capture): Promise<Delivery> {
  for (const [index, attempt] of ingestTries(capture).entries()) {
    const reply = await send(attempt);
    // A shortened capture the server refuses as invalid still gets its last, smallest try.
    if (reply.status === 413 || reply.status === 400 && index > 0) continue;
    if (reply.ok || reply.status === 400 || reply.status === 409) return 'done';
    return reply.status === 401 ? 'revoked' : 'later';
  }
  return 'done';
}
