import { describe, expect, it } from 'vitest';
import { undoPlan } from './undo';

const base = { result: 'ok' as const, destination: '', refs: {} };

describe('undo plans', () => {
  it('deletes a GitHub issue comment or review comment by its exact link', () => {
    expect(undoPlan({ ...base, app: 'github', type: 'comment', refs: { url: 'https://github.com/acme/web/pull/12#issuecomment-41' } }))
      .toMatchObject({ ok: true, kind: 'github_comment', label: 'Delete comment' });
    expect(undoPlan({ ...base, app: 'github', type: 'add_comment_to_pending_review', refs: {} })).toBeUndefined();
    expect(undoPlan({ ...base, app: 'github', type: 'comment', refs: { url: 'https://github.com/acme/web/pull/12#discussion_r77' } }))
      .toMatchObject({ ok: true, kind: 'github_review_comment' });
  });

  it('won’t guess which comment to delete without its link', () => {
    expect(undoPlan({ ...base, app: 'github', type: 'comment', refs: { pr: 12 } })).toMatchObject({ ok: false });
  });

  it('closes a pull request the agent opened', () => {
    expect(undoPlan({ ...base, app: 'github', type: 'pr_open', refs: { repo: 'acme/web', pr: 57 } }))
      .toMatchObject({ ok: true, kind: 'github_pr', label: 'Close pull request', confirm: expect.stringContaining('#57 in acme/web') });
  });

  it('deletes a Linear comment and moves a created issue to the trash', () => {
    expect(undoPlan({ ...base, app: 'linear', type: 'save_comment', refs: { commentId: '0f5c1b2a-1111-4222-8333-444455556666', issue: 'ENG-1387' } }))
      .toMatchObject({ ok: true, kind: 'linear_comment', confirm: expect.stringContaining('ENG-1387') });
    expect(undoPlan({ ...base, app: 'linear', type: 'issue_create', refs: { issue: 'eng-1463' } }))
      .toMatchObject({ ok: true, kind: 'linear_issue', confirm: expect.stringContaining('ENG-1463') });
  });

  it('never deletes an issue the agent only updated, or edits and deletes', () => {
    expect(undoPlan({ ...base, app: 'linear', type: 'issue_update', refs: { issue: 'ENG-1449' } })).toBeUndefined();
    expect(undoPlan({ ...base, app: 'github', type: 'comment_edit', refs: { url: 'https://github.com/acme/web/pull/12#issuecomment-41' } })).toBeUndefined();
  });

  it('explains what can’t be undone', () => {
    expect(undoPlan({ ...base, app: 'slack', type: 'message' })).toMatchObject({ ok: false, reason: expect.stringContaining('Slack') });
    expect(undoPlan({ ...base, app: 'github', type: 'force_push' })).toMatchObject({ ok: false });
  });

  it('offers nothing for a failed action', () => {
    expect(undoPlan({ ...base, result: 'error', app: 'github', type: 'pr_open', refs: { repo: 'acme/web', pr: 57 } })).toBeUndefined();
  });
});
