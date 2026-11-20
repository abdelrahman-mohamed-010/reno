import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CheckArgs, CheckName, ClaimCheck } from '../packages/core/claims';
import { matchPerson, runCheck, type Connections } from '../convex/claims/lib/checks';
import { messageParts } from '../convex/claims/lib/reader';

afterEach(() => vi.unstubAllGlobals());

function respond(routes: Record<string, unknown>) {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const hit = Object.entries(routes).find(([route]) => url.pathname.endsWith(route));
    return hit ? Response.json(hit[1]) : Response.json({ message: 'Not Found' }, { status: 404 });
  }));
}
const check = (name: CheckName, args: CheckArgs): ClaimCheck => ({ name, args, state: 'pending', evidence: [], runs: 0, done: false });
const connections = (extra: Partial<Connections> = {}): Connections => ({ github: async () => 'token', linear: 'token', ...extra });
const run = (name: CheckName, args: CheckArgs, extra?: Partial<Connections>) => runCheck(check(name, args), connections(extra), Date.now());
const web = { repo: 'acme/web', pr: 42 };
const pull = { state: 'open', merged: false, draft: false, changed_files: 12, html_url: 'https://github.com/acme/web/pull/42', head: { sha: 'a'.repeat(40), ref: 'feature' } };

describe('reading a long message in parts', () => {
  it('splits between paragraphs and keeps every character', () => {
    const report = Array.from({ length: 30 }, (_, index) => `Step ${index}: ${'done. '.repeat(60)}`).join('\n\n');
    const parts = messageParts(report, 6_000);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.length <= 6_000)).toBe(true);
    expect(parts.join('')).toBe(report);
    expect(messageParts('#42 is merged.')).toEqual(['#42 is merged.']);
  });

  it('cuts a line longer than a part without losing its end', () => {
    const line = 'x'.repeat(13_000);
    expect(messageParts(line, 6_000).map((part) => part.length)).toEqual([6_000, 6_000, 1_000]);
  });
});

describe('matching a written name to a GitHub account', () => {
  it('uses a part of the login when the profile has no name', () => {
    expect(matchPerson('Dana', [{ login: 'dana-qa' }, { login: 'sam-acme' }])).toEqual({ login: 'dana-qa' });
    expect(matchPerson('Dana Kim', [{ login: 'dana-qa' }, { login: 'sam-acme' }])).toEqual({ login: 'dana-qa' });
  });

  it('matches nobody when two logins fit, or the name is too short to tell', () => {
    expect(matchPerson('Dana', [{ login: 'dana-qa' }, { login: 'dana2' }])).toBe('ambiguous');
    expect(matchPerson('Al', [{ login: 'al-acme' }])).toBeUndefined();
  });
});

describe('pull request checks', () => {
  it('checks the draft state and the number of changed files', async () => {
    respond({ '/repos/acme/web/pulls/42': { ...pull, draft: true } });
    expect(await run('pr.draft', web)).toMatchObject({ state: 'holds' });
    expect(await run('pr.files_count', { ...web, count: 12 })).toMatchObject({ state: 'holds' });
    expect(await run('pr.files_count', { ...web, count: 61 })).toMatchObject({ state: 'fails', note: '#42 changes 12 files, not 61.' });
  });

  it('calls a change found only in tests weak evidence', async () => {
    respond({ '/repos/acme/web/pulls/42': pull, '/pulls/42/files': [{ filename: 'src/checkout.test.ts', status: 'modified', patch: '@@\n+expect(order_total).toBe(1);' }] });
    expect(await run('pr.diff_contains', { ...web, terms: ['order_total'] })).toMatchObject({ state: 'holds', weak: true });
  });

  it('checks that the pull request branch includes a commit', async () => {
    respond({ '/repos/acme/web/pulls/42': pull, [`/compare/9f8e7d6c5...${'a'.repeat(40)}`]: { status: 'behind', behind_by: 2 } });
    expect(await run('branch.contains', { ...web, base: '9f8e7d6c5' })).toMatchObject({ state: 'fails', note: expect.stringContaining('2 commits missing') });
  });

  it('never calls a statement false when Reno chose the pull request itself', async () => {
    respond({ '/repos/acme/web/pulls/42': pull });
    expect(await run('pr.merged', { ...web, linkedBy: 'session' }))
      .toMatchObject({ state: 'unavailable', unavailable: 'not_linked', note: expect.stringContaining('worked on it in this session') });
    expect(await run('pr.merged', web)).toMatchObject({ state: 'fails' });
  });
});

describe('code and commit checks', () => {
  const file = { content: btoa('const filter = { status: "active" };\nfetch("/orders?status=active");'), encoding: 'base64' };

  it('finds a file by name on the branch the message named', async () => {
    respond({ '/git/trees/staging': { tree: [{ path: 'src/checkout/CheckoutForm.tsx', type: 'blob' }] }, '/contents/src/checkout/CheckoutForm.tsx': file });
    const args = { repo: 'acme/web', path: 'CheckoutForm.tsx', ref: 'staging' };
    expect(await run('repo.file_contains', { ...args, terms: ['status=active'] })).toMatchObject({ state: 'holds' });
    expect(await run('repo.file_contains', { ...args, terms: ['status=paused'] })).toMatchObject({ state: 'unavailable', unavailable: 'unsupported' });
  });

  it('checks the files a commit changed', async () => {
    respond({ '/repos/acme/web/commits/a1b2c3d': { html_url: 'https://github.com/acme/web/commit/a1b2c3d', files: [{ filename: 'docs/README.md' }] } });
    expect(await run('commit.touches', { repo: 'acme/web', commit: 'a1b2c3d', path: 'README.md' })).toMatchObject({ state: 'holds' });
    expect(await run('commit.touches', { repo: 'acme/web', commit: 'a1b2c3d', path: 'CHANGELOG.md' })).toMatchObject({ state: 'fails' });
  });
});

describe('issue state', () => {
  const issue = (state: string) => respond({ '/graphql': { data: { issue: {
    url: 'https://linear.app/acme/issue/ENG-40', state: { name: state }, team: { states: { nodes: ['Todo', 'In Progress', 'In Review', 'In QA', 'Done'].map((name) => ({ name })) } },
  } } } });

  it('holds when the issue is in the named state', async () => {
    issue('In Review');
    expect(await run('issue.state', { issue: 'ENG-40', state: 'in review' })).toMatchObject({ state: 'holds' });
  });

  it('fails only for a state the team really has', async () => {
    issue('In Progress');
    expect(await run('issue.state', { issue: 'ENG-40', state: 'in review' })).toMatchObject({ state: 'fails', note: 'ENG-40 is In Progress.' });
    expect(await run('issue.state', { issue: 'ENG-40', state: 'ready for QA' })).toMatchObject({ state: 'unavailable', unavailable: 'unsupported' });
  });

  it('never judges a negated state', async () => {
    issue('In Review');
    expect(await run('issue.state', { issue: 'ENG-40', state: 'not in review' })).toMatchObject({ state: 'unavailable', unavailable: 'unsupported' });
  });
});

describe('where the agent posted', () => {
  const posts = [{ app: 'linear', places: ['ENG-40'], title: 'Commented on ENG-40', at: Date.now() - 60_000 }];

  it('holds when Reno recorded the post, and never fails when it didn’t', async () => {
    expect(await run('reno.posted', { app: 'linear', where: 'ENG-40' }, { posts })).toMatchObject({ state: 'holds' });
    expect(await run('reno.posted', { app: 'linear', where: 'ENG-41' }, { posts })).toMatchObject({ state: 'unavailable', unavailable: 'not_linked' });
  });
});
