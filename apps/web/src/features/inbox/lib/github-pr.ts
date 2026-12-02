import { githubCommentLocation, type Action } from '@reno/core';

const repoPattern = /^[\w.-]+\/[\w.-]+$/;

export type GithubPrTarget = { repo: string; pr: number };

/** Returns the linked GitHub pull request (`owner/repo` + PR number) for an inbox item, if any. */
export function githubPrTarget(item?: Pick<Action, 'app' | 'refs'>): GithubPrTarget | undefined {
  if (!item) return undefined;
  if (item.refs.repo && item.refs.pr && repoPattern.test(item.refs.repo)) {
    return { repo: item.refs.repo, pr: item.refs.pr };
  }
  const location = item.app === 'github' ? githubCommentLocation(item.refs.url) : undefined;
  if (location && location.parent === 'pull') {
    return { repo: location.repo, pr: location.number };
  }
  return undefined;
}
