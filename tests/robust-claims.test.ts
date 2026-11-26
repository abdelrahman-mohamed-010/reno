// The cases a real account turned up: a claim made in a Linear review, an issue that was only named, a Slack
// mention of a reviewer, and a file the message said changed.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { classify, undoPlan } from '../packages/core/index';
import { linearReviewLocation } from '../packages/core/comments';
import { groundStatements, type ClaimContext } from '../packages/core/claims';
import { normalize } from '../packages/cli/hooks';
import { findReviewPullRequest } from '../convex/inbox/lib/githubComments';
import { runCheck } from '../convex/claims/lib/checks';

const reviewUrl = 'https://linear.app/acme/review/feateng-1438-the-report-page-545a09643e08';
const statement = (quote: string, checks: unknown[]) => ({ quote, meaning: quote, confidence: 0.9, checks });

afterEach(() => vi.unstubAllGlobals());

describe('comments on a Linear review', () => {
  it('reads the review link, with or without its title slug', () => {
    expect(linearReviewLocation(`${reviewUrl}?openGuide=true`)).toEqual({ url: reviewUrl, workspace: 'acme', slugId: '545a09643e08' });
    expect(linearReviewLocation('https://linear.app/acme/review/545a09643e08')?.slugId).toBe('545a09643e08');
    expect(linearReviewLocation('https://linear.app/acme/issue/ENG-1438/x')).toBeUndefined();
    expect(linearReviewLocation('https://evil.example/acme/review/x-545a09643e08')).toBeUndefined();
  });

  it('captures the review link and calls it a review comment, not an issue comment', () => {
    const record = normalize({
      hook_event_name: 'PostToolUse', session_id: 's', tool_name: 'mcp__claude_ai_Linear__save_diff_comment', tool_use_id: 't1',
      tool_input: { urlOrId: reviewUrl, body: 'CI is green on all three shards.' },
      tool_response: { structuredContent: { success: true, comment: { id: '4634cb84-7235-49a6-825c-571b86e6b39b', body: 'CI is green on all three shards.' } } },
    })!.record;
    expect(record.refs.review).toBe(reviewUrl);
    expect(classify(record)).toMatchObject({ app: 'linear', title: 'Commented on a Linear review' });
    expect(classify({ ...record, refs: { ...record.refs, pr: 317 } })).toMatchObject({ title: 'Commented on PR #317 in Linear' });
  });

  it('never offers Undo through Linear’s issue comment API', () => {
    const plan = undoPlan({ app: 'linear', type: 'save_diff_comment', result: 'ok', destination: '', refs: { commentId: '4634cb84-7235-49a6-825c-571b86e6b39b', review: reviewUrl } });
    expect(plan).toMatchObject({ ok: false });
  });

  it('captures a submitted review and its returned comment independently of an earlier review comment', () => {
    const tool = 'mcp__claude_ai_Linear__submit_diff_review';
    const body = 'Approved. CI is green on all three shards.';
    const record = normalize({
      hook_event_name: 'PostToolUse', session_id: 'second-session', tool_name: tool, tool_use_id: 'submit-review',
      tool_input: { urlOrId: reviewUrl },
      tool_response: JSON.stringify({ success: true, comment: {
        id: '4634cb84-7235-49a6-825c-571b86e6b39b', body, author: { name: 'Example Reviewer' },
      } }),
    })!.record;
    expect(record).toMatchObject({ tool, sessionId: 'second-session', result: 'ok', content: body,
      refs: { review: reviewUrl, commentId: '4634cb84-7235-49a6-825c-571b86e6b39b', author: 'Example Reviewer' } });
    expect(classify(record)).toMatchObject({ app: 'linear', type: 'submit_diff_review', title: 'Submitted a Linear code review' });
    expect(classify({ ...record, refs: { ...record.refs, pr: 317 } })?.title).toBe('Submitted a review on PR #317 in Linear');
    expect(classify({ ...record, result: 'error' })?.title).toBe('Tried to submit a Linear code review');
  });
});

describe('finding the pull request a Linear review mirrors', () => {
  const linkBack = { user: { login: 'linear-code[bot]', type: 'Bot' }, body: `<!-- linear-review-link -->\n<p><a href="${reviewUrl}?openGuide=true">Review in Linear</a></p>` };

  function github(hits: { repo: string; number: number }[], comments: Record<number, unknown[]>) {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      calls.push(input);
      if (input.includes('/search/issues')) return Response.json({ items: hits.map(({ repo, number }) => ({ number, repository_url: `https://api.github.com/repos/${repo}`, pull_request: {} })) });
      const match = /\/issues\/(\d+)\/comments/.exec(input);
      return Response.json(match ? comments[Number(match[1])] ?? [] : []);
    }));
    return calls;
  }
  const token = async () => 'token';

  it('links the pull request whose Linear link-back carries this exact review', async () => {
    const calls = github([{ repo: 'acme/web', number: 317 }], { 317: [linkBack] });
    expect(await findReviewPullRequest(token, 'acme/web', reviewUrl)).toEqual({ repo: 'acme/web', pr: 317 });
    expect(decodeURIComponent(calls[0])).toContain('q=545a09643e08 type:pr');
  });

  it('links nothing on a person’s comment, a different review, or two candidates', async () => {
    github([{ repo: 'acme/web', number: 317 }], { 317: [{ ...linkBack, user: { login: 'someone', type: 'User' } }] });
    expect(await findReviewPullRequest(token, 'acme/web', reviewUrl)).toBe('none');
    github([{ repo: 'acme/web', number: 317 }], { 317: [{ ...linkBack, body: linkBack.body.replace('545a09643e08', '545a09643e09') }] });
    expect(await findReviewPullRequest(token, 'acme/web', reviewUrl)).toBe('none');
    github([{ repo: 'acme/web', number: 317 }, { repo: 'acme/api', number: 9 }], { 317: [linkBack], 9: [linkBack] });
    expect(await findReviewPullRequest(token, 'acme/web', reviewUrl)).toBe('ambiguous');
  });
});

describe('statements are only checked for what they say', () => {
  const context = (text: string, extra: Partial<ClaimContext> = {}): ClaimContext => ({ text, prs: [], issues: ['ENG-1464'], sentryIssues: [], ...extra });

  it('doesn’t check that an issue is done when the message only names it', () => {
    const named = 'The permissions gap is ENG-1464.';
    expect(groundStatements([statement(named, [{ name: 'issue.done', issue: 'ENG-1464' }])], context(named))).toEqual([]);
    const done = 'ENG-1464 is done.';
    expect(groundStatements([statement(done, [{ name: 'issue.done', issue: 'ENG-1464' }])], context(done))[0].checks[0]).toMatchObject({ name: 'issue.done', state: 'pending' });
  });

  it('checks CI on the pull request the message was posted on', () => {
    const text = 'CI is green on all three shards.';
    const subject = { repo: 'acme/web', pr: 317 };
    expect(groundStatements([statement(text, [{ name: 'pr.ci_passed' }])], context(text, { subject, prs: [subject] }))[0].checks[0])
      .toMatchObject({ state: 'pending', args: { repo: 'acme/web', pr: 317 } });
  });

  it('won’t assume the posted-on pull request when the message names another', () => {
    const text = 'Matches mobile#2172. CI is green on all three shards.';
    const subject = { repo: 'acme/web', pr: 317 };
    expect(groundStatements([statement('CI is green on all three shards.', [{ name: 'pr.ci_passed' }])], context(text, { subject, prs: [subject] }))[0].checks[0])
      .toMatchObject({ state: 'unavailable', unavailable: 'not_linked' });
  });

  it('lists what a change contains as not checked: it isn’t a claim about state', () => {
    const text = 'The auth-flow SKILL.md lines are updated to match.';
    const subject = { repo: 'acme/web', pr: 314 };
    expect(groundStatements([statement(text, [{ name: 'pr.diff_contains', pr: 314, terms: ['SKILL.md'] }])], context(text, { subject, prs: [subject] }))[0].checks[0])
      .toMatchObject({ name: 'unsupported', state: 'unavailable', unavailable: 'unsupported', args: { what: 'what the pull request changes' } });
  });
});

describe('checks against GitHub', () => {
  function github(routes: Record<string, unknown>) {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const path = new URL(input).pathname;
      const hit = Object.entries(routes).find(([route]) => path === route || path.endsWith(route));
      return hit ? Response.json(hit[1]) : Response.json([]);
    }));
  }
  const pull = { state: 'open', merged: false, html_url: 'https://github.com/acme/web/pull/2175', head: { sha: 'a'.repeat(40), ref: 'f' }, requested_reviewers: [{ login: 'srivera' }] };
  const connections = (extra = {}) => ({ github: async () => 'token', ...extra });

  it('matches a Slack mention to a reviewer through the person’s Slack name', async () => {
    github({ '/repos/acme/web/pulls/2175': pull, '/users/srivera': { login: 'srivera', name: 'Sam Rivera' } });
    const check = { name: 'pr.review_requested' as const, args: { repo: 'acme/web', pr: 2175, person: 'U0ACMESAM01' }, state: 'pending' as const, evidence: [], runs: 0, done: false };
    expect(await runCheck(check, connections({ slackPeople: [{ id: 'U0ACMESAM01', name: 'Sam Rivera' }] }), Date.now())).toMatchObject({ state: 'holds' });
    // Without the Slack name, Reno says it can't tell instead of guessing.
    expect(await runCheck(check, connections(), Date.now())).toMatchObject({ state: 'unavailable', unavailable: 'not_linked' });
  });

  it('finishes a diff check saved before Reno stopped checking them as not checked, never false', async () => {
    github({ '/repos/acme/web/pulls/314': { ...pull, html_url: 'https://github.com/acme/web/pull/314' },
      '/pulls/314/files': [{ filename: '.claude/skills/auth-flow/SKILL.md', status: 'modified', patch: '@@\n+new line' }] });
    const check = { name: 'pr.diff_contains' as const, args: { repo: 'acme/web', pr: 314, terms: ['README.md'] }, state: 'pending' as const, evidence: [], runs: 0, done: false };
    expect(await runCheck(check, connections(), Date.now())).toMatchObject({ state: 'unavailable', unavailable: 'unsupported' });
  });
});
