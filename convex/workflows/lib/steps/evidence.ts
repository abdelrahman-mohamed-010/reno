// Evidence steps: read a provider and continue on the branch that matches what it says. Anything Reno can't be sure
// of goes down "Can't tell", never down a branch that would raise an alarm.
import type { ActionCtx } from '../../../_generated/server';
import { internal } from '../../../_generated/api';
import type { Doc } from '../../../_generated/dataModel';
import type { Installation } from '../../../integrations/providers/githubApp';
import { githubCommentLocation } from '../../../../packages/core/comments';
import { sentryIssueId, sentryIssueLocation, sentryOrganization, type SentryConnection } from '../../../../packages/core/sentry';
import { decrypt } from '../../../model/crypto';
import { ci, pull } from '../../../claims/lib/checks';
import { githubAccess } from '../../../integrations/providers/githubApp';
import { github, repoPath } from '../../../integrations/providers/github';
import { readRetry } from '../../../integrations/providers/http';
import { checkIssue } from '../../../integrations/providers/sentry';
import { done, failed, later, type StepReply } from '../runner';
import type { ContextOf, RunContext } from './context';

export type EvidenceData = {
  github: { encryptedToken: string; githubApp?: { installations: Installation[] } } | null;
  sentry: { connection: SentryConnection; encryptedToken: string } | null;
  session: Pick<Doc<'sessions'>, 'repo' | 'branch'> | null;
};

const unknown = (summary: string) => done(summary, ['unknown']);
const repoName = /^[\w.-]+\/[\w.-]+$/;

/** The pull request the event is about: the claim's, the item's, or the one the comment is on. */
function pullTarget({ subject }: RunContext) {
  const fromClaim = subject?.claim?.checks.find((check) => check.args.repo && check.args.pr);
  if (fromClaim?.args.repo && fromClaim.args.pr) return { repo: fromClaim.args.repo, pr: fromClaim.args.pr };
  const item = subject?.item;
  if (item?.refs.repo && item.refs.pr && repoName.test(item.refs.repo)) return { repo: item.refs.repo, pr: item.refs.pr };
  const location = item?.app === 'github' ? githubCommentLocation(item.refs.url) : undefined;
  if (location?.parent === 'pull') return { repo: location.repo, pr: location.number };
}

async function githubToken(data: EvidenceData, repo: string) {
  if (!data.github) return { error: 'GitHub isn’t connected in this workspace.' };
  try { return { token: await githubAccess(data.github, repo, 'read') }; }
  catch (error) {
    const message = error && typeof error === 'object' && 'data' in error && typeof error.data === 'string' ? error.data : 'Reno couldn’t get access to GitHub.';
    return { error: message };
  }
}

async function checkCi(context: ContextOf<'ev.ci'>, data: EvidenceData, attempt: number): Promise<StepReply> {
  const item = context.subject?.item;
  const target = pullTarget(context);
  const repo = target?.repo ?? item?.refs.repo;
  if (!repo || !repoName.test(repo)) return unknown('Reno couldn’t tell which pull request or commit to check.');
  const access = await githubToken(data, repo);
  if (!access.token) return unknown(access.error ?? 'GitHub isn’t connected.');
  let sha = target ? undefined : item?.refs.commit;
  let where = sha ? sha.slice(0, 7) : '';
  if (target) {
    const loaded = await pull(access.token, target.repo, target.pr);
    if ('result' in loaded) return unknown(loaded.result.note ?? `Reno couldn’t open #${target.pr}.`);
    const head = loaded.pull.head && typeof loaded.pull.head === 'object' ? (loaded.pull.head as { sha?: unknown }).sha : undefined;
    sha = typeof head === 'string' ? head : undefined;
    where = `#${target.pr}`;
  }
  if (!sha || !/^[a-f0-9]{7,40}$/i.test(sha)) return unknown('Reno couldn’t tell which commit to check.');
  const result = await ci(access.token, repo, sha, context.subject?.item?.at ?? context.run.at);
  if (result.state === 'holds') return done(`CI passed on ${where}.`, ['passed']);
  if (result.state === 'fails') return done(result.note ?? `CI failed on ${where}.`, ['failed']);
  if (result.state === 'pending') {
    // Up to an hour, checking every five minutes.
    if (context.node.settings.waitForResult && attempt < 12) return later(5 * 60_000, `${result.note ?? 'CI is still running.'} Checking again in 5 minutes.`);
    return unknown(`${result.note ?? 'CI is still running.'} Reno stopped waiting.`);
  }
  return unknown(result.note ?? 'Reno couldn’t read CI results.');
}

async function checkPullRequest(context: ContextOf<'ev.pull_request'>, data: EvidenceData): Promise<StepReply> {
  const target = pullTarget(context);
  if (!target) return unknown('Reno couldn’t tell which pull request this is about.');
  const access = await githubToken(data, target.repo);
  if (!access.token) return unknown(access.error ?? 'GitHub isn’t connected.');
  const loaded = await pull(access.token, target.repo, target.pr);
  if ('result' in loaded) return unknown(loaded.result.note ?? `Reno couldn’t open #${target.pr}.`);
  if (loaded.pull.merged) return done(`#${target.pr} is merged.`, ['merged']);
  if (loaded.pull.state === 'closed') return done(`#${target.pr} was closed without merging.`, ['closed']);
  return done(`#${target.pr} is open.`, ['open']);
}

async function checkBranch(context: ContextOf<'ev.branch'>, data: EvidenceData): Promise<StepReply> {
  const repo = context.subject?.item?.refs.repo ?? data.session?.repo;
  const branch = data.session?.branch;
  if (!repo || !repoName.test(repo) || !branch) return unknown('Reno couldn’t tell which branch this is about.');
  const access = await githubToken(data, repo);
  if (!access.token) return unknown(access.error ?? 'GitHub isn’t connected.');
  const info = await github(`repos/${repoPath(repo)}`, { token: access.token, retry: readRetry });
  if (!info.ok) return unknown(`Reno couldn’t open ${repo} on GitHub.`);
  const base = (await info.json() as { default_branch?: unknown }).default_branch;
  if (typeof base !== 'string') return unknown(`Reno couldn’t tell ${repo}’s default branch.`);
  if (base === branch) return done(`${branch} is the default branch.`, ['merged']);
  const compare = await github(`repos/${repoPath(repo)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}`, { token: access.token, retry: readRetry });
  if (compare.status === 404) return unknown(`${branch} isn’t on GitHub. It may have been deleted, so Reno can’t compare it.`);
  if (!compare.ok) return unknown('GitHub didn’t compare the branch. Reno skipped this check.');
  const body = await compare.json() as { status?: unknown; ahead_by?: unknown };
  const ahead = typeof body.ahead_by === 'number' ? body.ahead_by : undefined;
  if (body.status === 'identical' || body.status === 'behind' || ahead === 0) return done(`Everything on ${branch} is in ${base}.`, ['merged']);
  if (ahead && ahead > 0) return done(`${branch} has ${ahead} commit${ahead === 1 ? '' : 's'} that aren’t in ${base}.`, ['unmerged']);
  return unknown('GitHub’s answer didn’t say whether the branch is merged.');
}

async function countSentryEvents(context: ContextOf<'ev.sentry'>, data: EvidenceData): Promise<StepReply> {
  const { item, claim } = context.subject ?? {};
  const fromItem = item?.app === 'sentry' ? sentryIssueId(item.refs.issue) ?? sentryIssueLocation(item.refs.url)?.id : undefined;
  const issue = fromItem ?? claim?.checks.find((check) => check.name === 'sentry.quiet')?.args.issue;
  if (!issue) return unknown('Reno couldn’t tell which Sentry issue this is about.');
  if (!data.sentry) return unknown('Sentry isn’t connected in this workspace.');
  const organization = data.sentry.connection.organization;
  if (!sentryOrganization.test(organization) || (item?.refs.sentryOrganization && item.refs.sentryOrganization !== organization)) {
    return unknown('The issue belongs to a different Sentry organization.');
  }
  const now = Date.now();
  const { window, threshold } = context.node.settings;
  const since = window === 'last_hour' ? now - 3_600_000 : window === 'last_day' ? now - 86_400_000 : item?.at ?? context.run.at;
  try {
    const outcome = await checkIssue(data.sentry.connection, await decrypt(data.sentry.encryptedToken), issue, since, now);
    const count = `${outcome.events}${outcome.capped ? '+' : ''} event${outcome.events === 1 ? '' : 's'}`;
    return outcome.events > threshold ? done(`Sentry ${issue} had ${count}.`, ['above']) : done(`Sentry ${issue} had ${count}.`, ['within']);
  } catch {
    return unknown(`Reno couldn’t read Sentry ${issue}.`);
  }
}

export async function runEvidenceStep(ctx: ActionCtx, context: ContextOf<'ev.ci' | 'ev.pull_request' | 'ev.branch' | 'ev.sentry'>, attempt: number): Promise<StepReply> {
  const data: EvidenceData = await ctx.runQuery(internal.workflows.steps.evidenceData, { runId: context.run._id });
  return checkEvidence(context, data, attempt);
}

/** The check itself, from data already loaded. A test run calls this too (workflows/test.ts): it only reads. */
export async function checkEvidence(context: ContextOf<'ev.ci' | 'ev.pull_request' | 'ev.branch' | 'ev.sentry'>, data: EvidenceData, attempt: number): Promise<StepReply> {
  try {
    switch (context.node.type) {
      case 'ev.ci': return await checkCi(context as ContextOf<'ev.ci'>, data, attempt);
      case 'ev.pull_request': return await checkPullRequest(context as ContextOf<'ev.pull_request'>, data);
      case 'ev.branch': return await checkBranch(context as ContextOf<'ev.branch'>, data);
      case 'ev.sentry': return await countSentryEvents(context as ContextOf<'ev.sentry'>, data);
    }
  } catch {
    return unknown('The provider didn’t respond, so Reno couldn’t tell.');
  }
  return failed('This step can’t run here.');
}
