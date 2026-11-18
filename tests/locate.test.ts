import { afterEach, describe, expect, it, vi } from 'vitest';
import { findGithubComment } from '../convex/locate';
import { undoPlan } from '../packages/core/index';

const at = Date.parse('2026-11-18T16:07:08Z');
const item = { app: 'github', type: 'comment', result: 'ok', at, refs: { repo: 'Generation-Marketing/flair-frontend', pr: 315 } };
const comment = (id: number, login: string, offset: number, body = 'Updated the export.') => ({
  id, body, user: { login }, created_at: new Date(at + offset).toISOString(),
  html_url: `https://github.com/Generation-Marketing/flair-frontend/pull/315#issuecomment-${id}`,
});

function github(comments: unknown[]) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    calls.push(input);
    return input.endsWith('/user') ? Response.json({ login: 'Abdelrahman-Mohamed-010' }) : Response.json(comments);
  }));
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('finding a GitHub comment without its link', () => {
  it('finds the one comment by the connected account, posted at the captured time', async () => {
    const calls = github([comment(1, 'razi-ak', 2_000), comment(2, 'abdelrahman-mohamed-010', 4_000), comment(3, 'abdelrahman-mohamed-010', -20 * 60_000)]);
    const found = await findGithubComment('token', item);
    expect(found).toMatchObject({ commentId: '2', author: 'abdelrahman-mohamed-010', body: 'Updated the export.',
      url: 'https://github.com/Generation-Marketing/flair-frontend/pull/315#issuecomment-2' });
    expect(calls[1]).toContain('/repos/Generation-Marketing/flair-frontend/issues/315/comments?since=');
    // Once found, the comment can be undone.
    expect(undoPlan({ ...item, result: 'ok', app: 'github', destination: '', refs: { ...item.refs, url: (found as { url: string }).url } })).toMatchObject({ ok: true, kind: 'github_comment' });
  });

  it('won’t guess between two comments from the same account at that time', async () => {
    github([comment(1, 'abdelrahman-mohamed-010', 1_000), comment(2, 'abdelrahman-mohamed-010', 30_000)]);
    expect(await findGithubComment('token', item)).toBe('ambiguous');
  });

  it('uses the captured text to tell them apart, and refuses a different text', async () => {
    github([comment(1, 'abdelrahman-mohamed-010', 1_000, 'First'), comment(2, 'abdelrahman-mohamed-010', 30_000, 'Second')]);
    expect(await findGithubComment('token', { ...item, content: 'Second' })).toMatchObject({ commentId: '2' });
    expect(await findGithubComment('token', { ...item, content: 'Third' })).toBe('none');
  });

  it('finds nothing from other people or outside the time window', async () => {
    github([comment(1, 'razi-ak', 1_000), comment(2, 'abdelrahman-mohamed-010', 10 * 60_000)]);
    expect(await findGithubComment('token', item)).toBe('none');
  });

  it('only looks for posted GitHub comments on a known pull request', async () => {
    const calls = github([]);
    expect(await findGithubComment('token', { ...item, type: 'comment_edit' })).toBe('none');
    expect(await findGithubComment('token', { ...item, refs: { repo: 'acme/web' } })).toBe('none');
    expect(await findGithubComment('token', { ...item, refs: { ...item.refs, url: 'https://github.com/acme/web/pull/1#issuecomment-9' } })).toBe('none');
    expect(calls).toEqual([]);
  });
});
