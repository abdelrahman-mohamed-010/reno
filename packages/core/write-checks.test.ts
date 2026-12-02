import { describe, expect, it } from 'vitest';
import { failureStands, reviewRequestTitle, sameWrite } from './write-checks';
import { shellWrites } from './shell';
import { flagReasons } from './notifications';
import { triggerMatches, workflowFacts } from './workflows/conditions';

const write = (fields: Partial<Parameters<typeof sameWrite>[0]> = {}) => ({
  app: 'github' as const, type: 'comment', destination: '', content: 'Ready for review.', at: 1_000, sessionId: 's', result: 'error' as const,
  refs: { repo: 'acme/web', pr: 24 }, ...fields,
});

describe('a failed write that still stands', () => {
  it('is one Reno is sure of, and the agent didn’t redo', () => {
    expect(failureStands({ result: 'error' })).toBe(true);
    expect(failureStands({ result: 'error', resultUnsure: true })).toBe(false);
    expect(failureStands({ result: 'error', redoneBy: { actionId: 'later', at: 2_000 } })).toBe(false);
    expect(failureStands({ result: 'ok' })).toBe(false);
  });

  it('is the only kind of failure that needs you or starts a failed-write workflow', () => {
    const item = { app: 'github' as const, type: 'comment', title: 'Tried to comment', destination: '', result: 'error' as const, refs: {} };
    expect(flagReasons(item).map(({ label }) => label)).toEqual(['failed write']);
    expect(flagReasons({ ...item, resultUnsure: true })).toEqual([]);
    expect(flagReasons({ ...item, redoneBy: { actionId: 'later', at: 2_000 } })).toEqual([]);
    const trigger = { id: 'trigger', type: 'trigger.write_failed', at: [0, 0], settings: { apps: [] } } as never;
    const event = { type: 'action', actionId: 'x' } as const;
    expect(triggerMatches(trigger, event, workflowFacts({ item, quiet: false }))).toBe(true);
    expect(triggerMatches(trigger, event, workflowFacts({ item: { ...item, resultUnsure: true }, quiet: false }))).toBe(false);
  });
});

describe('the agent doing a failed write again', () => {
  it('counts the same message or comment to the same place, later in the same session', () => {
    expect(sameWrite(write(), write({ result: 'ok', at: 2_000, content: 'Ready for review.\r\n' }))).toBe(true);
    // Something else said, somewhere else, earlier, in another session, or a failure again: not the same write done.
    expect(sameWrite(write(), write({ result: 'ok', at: 2_000, content: 'Tests pass.' }))).toBe(false);
    expect(sameWrite(write(), write({ result: 'ok', at: 2_000, refs: { repo: 'acme/web', pr: 25 } }))).toBe(false);
    expect(sameWrite(write(), write({ result: 'ok', at: 500 }))).toBe(false);
    expect(sameWrite(write(), write({ result: 'ok', at: 2_000, sessionId: 'other' }))).toBe(false);
    expect(sameWrite(write(), write({ at: 2_000 }))).toBe(false);
    // Without the text of both, Reno can't say it's the same.
    expect(sameWrite(write({ content: undefined }), write({ result: 'ok', at: 2_000, content: undefined }))).toBe(false);
  });

  it('counts a review request that asks at least the same people, and a push to the same branch', () => {
    const asked = write({ type: 'review_request', content: undefined, refs: { repo: 'acme/web', pr: 24, reviewers: ['Sam', 'lee'] } });
    expect(sameWrite(asked, { ...asked, result: 'ok', at: 2_000, refs: { repo: 'acme/web', pr: 24, reviewers: ['sam', 'lee', 'kim'] } })).toBe(true);
    expect(sameWrite(asked, { ...asked, result: 'ok', at: 2_000, refs: { repo: 'acme/web', pr: 24, reviewers: ['sam'] } })).toBe(false);
    const push = write({ type: 'push', content: undefined, refs: { repo: 'acme/web', branch: 'fix/login' } });
    expect(sameWrite(push, { ...push, result: 'ok', at: 2_000 })).toBe(true);
    expect(sameWrite(push, { ...push, result: 'ok', at: 2_000, refs: { repo: 'acme/web', branch: 'main' } })).toBe(false);
  });

  it('names a review request one way everywhere', () => {
    expect(reviewRequestTitle({ pr: 332, reviewers: ['sam', 'acme/web-team'] })).toBe('Requested a review from sam, acme/web-team on #332');
  });
});

describe('whether a write is the last command in its call', () => {
  it('is last with nothing after it but a dropped output', () => {
    expect(shellWrites('gh pr comment 24 --body "Ready"', 'Bash').map(({ last }) => last)).toEqual([true]);
    expect(shellWrites('cd web && gh pr comment 24 --body "Ready"', 'Bash').map(({ last }) => last)).toEqual([true]);
    expect(shellWrites('gh pr edit 24 --add-reviewer sam | Out-Null', 'PowerShell').map(({ last }) => last)).toEqual([true]);
  });

  it('isn’t last with any command after it', () => {
    expect(shellWrites('gh pr edit 24 --add-reviewer sam | Out-Null; gh pr view 24', 'PowerShell').map(({ last }) => last)).toEqual([false]);
    expect(shellWrites('git push && gh pr create --title "Login" --body "Adds login."', 'Bash').map(({ type, last }) => [type, last]))
      .toEqual([['push', false], ['pr_open', true]]);
    expect(shellWrites('gh pr comment 24 --body "Ready" | tail -1', 'Bash').map(({ last }) => last)).toEqual([false]);
  });
});

describe('writes inside blocks', () => {
  const of = (command: string, tool: string) => shellWrites(command, tool).map(({ type, last, maybe }) => [type, last, Boolean(maybe)]);

  it('finds them, and marks the ones that may not have run', () => {
    expect(of('git add -A; if ($?) { git commit -m "x" }; if ($?) { git push origin main }; git status', 'PowerShell')).toEqual([['push', false, true]]);
    expect(of('try { git push origin main } finally { Pop-Location }', 'PowerShell')).toEqual([['push', false, false]]);
    expect(of('if ($LASTEXITCODE -eq 0) { gh pr merge 12 --squash } else { gh pr comment 12 --body "CI failed" }', 'PowerShell'))
      .toEqual([['pr_merge', false, true], ['comment', true, true]]);
    expect(of('git push origin main || gh pr comment 12 --body "Push failed"', 'Bash')).toEqual([['push', false, false], ['comment', true, true]]);
    expect(of('if git push origin main; then gh pr create --fill; fi', 'Bash')).toEqual([['push', false, false], ['pr_open', true, true]]);
    expect(of('for n in 12 13; do gh pr comment $n --body "Ready"; done', 'Bash')).toEqual([['comment', true, true]]);
    expect(of('{ git push origin main; } && echo ok', 'Bash')).toEqual([['push', false, false]]);
  });

  it('leaves braces that aren’t blocks alone', () => {
    expect(of('git stash show stash@{0}; echo ${HOME}; git push origin main', 'Bash')).toEqual([['push', true, false]]);
    expect(of('$body = @{ title = "x" }; git push origin main', 'PowerShell')).toEqual([['push', true, false]]);
    expect(of(String.raw`find . -name "*.orig" -exec rm {} \; && git push origin main`, 'Bash')).toEqual([['push', true, false]]);
  });

  it('follows the folder into and out of blocks', () => {
    const dirs = (command: string, tool: string) => shellWrites(command, tool).map(({ dir, dirUnknown }) => dir ?? (dirUnknown ? '?' : '.'));
    expect(dirs('(cd ../api && git push) && git push', 'Bash')).toEqual(['../api', '.']);
    expect(dirs(String.raw`if ($?) { Set-Location ..\api }; git push`, 'PowerShell')).toEqual(['?']);
    expect(dirs(String.raw`try { Set-Location ..\api } catch { }; git push`, 'PowerShell')).toEqual([String.raw`..\api`]);
  });
});
