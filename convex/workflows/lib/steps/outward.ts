import type { ActionCtx } from '../../../_generated/server';
import { internal } from '../../../_generated/api';
import {
  agentName, attentionReason, claimStateLabels, displayTitle, eventTopic, extractLinearIssueKeys, fillMessage, formatSessionDuration,
  normalizeGithubReviewer, normalizeGithubTeam, parseCodeowners, redact, webhookUrlProblem,
  type Action, type MessageSegment, type ReaderTime, type RedactionRule, type Session,
} from '../../../../packages/core/index';
import { githubCommentLocation } from '../../../../packages/core/comments';
import { correctionFor } from '../../../claims/lib/correction';
import { github, githubGraphql, repoPath } from '../../../integrations/providers/github';
import { githubAccess, type Installation } from '../../../integrations/providers/githubApp';
import { jsonBody, readRetry } from '../../../integrations/providers/http';
import { linear } from '../../../integrations/providers/linear';
import { decrypt } from '../../../model/crypto';
import { renoLink, renderMessage, withLines, type RenderedMessage } from '../../../notifications/lib/deliver';
import { done, failed, later, skipped, type StepReply } from '../runner';
import type { ContextOf, RunContext } from './context';
import { composeMessage, messageValues, runLines, type DeliveryData } from './delivery';

export type OutwardData = {
  name: string;
  github: { encryptedToken: string; githubApp?: { installations: Installation[] } } | null;
  linear: { encryptedToken: string } | null;
  actions: Action[];
  session?: Pick<Session, 'repo' | 'branch' | 'folder' | 'startedAt' | 'endedAt'>;
  findings: string[];
  time: ReaderTime;
  redactions?: RedactionRule[];
};

type GithubTarget = { repo: string; number: number; kind: 'pull' | 'issue' };
const repoPattern = /^[\w.-]+\/[\w.-]+$/;
const linearIssuePattern = /^[A-Z][A-Z0-9]{1,9}-\d{1,6}$/i;

function parseRetryAfter(header: string | null, fallbackMs = 30_000): number {
  if (!header) return fallbackMs;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(300_000, Math.max(2_000, Math.round(seconds * 1000)));
  const date = Date.parse(header);
  if (Number.isFinite(date) && date > Date.now()) return Math.min(300_000, Math.max(2_000, date - Date.now()));
  return fallbackMs;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'data' in error && typeof error.data === 'string') return error.data;
  return fallback;
}

function segmentsToMarkdown(segments: MessageSegment[], url?: string, rules?: RedactionRule[]): string {
  return segments.map((segment) => segment.link ? (url ? `[${segment.text}](${url})` : segment.text) : redact(segment.text, rules)).join('');
}

function renderedToMarkdown(rendered: RenderedMessage): string {
  const body = rendered.parts.map(({ text, url }) => url ? `[${text}](${url})` : text).join('').trim();
  return rendered.url ? `${body}\n\n[Open in Reno](${rendered.url})` : body;
}

function renderedToPlainText(rendered: RenderedMessage): string {
  return rendered.parts.map(({ text }) => text).join('').trim();
}

function fallbackRenoUrl(context: RunContext): string | undefined {
  const { run, scope, subject } = context;
  if (subject?.item) return renoLink(`/actions/${encodeURIComponent(subject.item.id)}`, scope.workspaceId);
  if (run.event.type === 'session') return renoLink(`/sessions/${encodeURIComponent(run.event.sessionId)}`, scope.workspaceId);
  return renoLink('/', scope.workspaceId);
}

// ---------------------------------------------------------------------------------------------
// Target resolution (GitHub PR / Issue & linked Linear Issue)

export function githubTargetFromAction(action: Pick<Action, 'app' | 'refs'>, pullOnly: boolean): GithubTarget | undefined {
  if (action.refs.repo && action.refs.pr && repoPattern.test(action.refs.repo)) {
    return { repo: action.refs.repo, number: action.refs.pr, kind: 'pull' };
  }
  const location = action.app === 'github' ? githubCommentLocation(action.refs.url) : undefined;
  if (location && (!pullOnly || location.parent === 'pull')) {
    return { repo: location.repo, number: location.number, kind: location.parent === 'pull' ? 'pull' : 'issue' };
  }
  if (!pullOnly && action.app === 'github' && action.refs.repo && action.refs.issue && repoPattern.test(action.refs.repo)) {
    const number = Number(action.refs.issue.replace(/^#/, ''));
    if (Number.isSafeInteger(number) && number > 0) return { repo: action.refs.repo, number, kind: 'issue' };
  }
  return undefined;
}

function resolveGithubTarget(context: RunContext, actions: Action[], pullOnly: boolean): GithubTarget | undefined {
  const fromClaim = context.subject?.claim?.checks.find((check) => check.args.repo && check.args.pr);
  if (fromClaim?.args.repo && fromClaim.args.pr && repoPattern.test(fromClaim.args.repo)) {
    return { repo: fromClaim.args.repo, number: fromClaim.args.pr, kind: 'pull' };
  }
  if (context.subject?.item) {
    const direct = githubTargetFromAction(context.subject.item, pullOnly);
    if (direct) return direct;
  }
  // Fall back to the most recent GitHub PR (preferred) or issue touched in the same session.
  const ordered = [...actions].sort((a, b) => b.at - a.at);
  for (const action of ordered) {
    const pull = githubTargetFromAction(action, true);
    if (pull) return pull;
  }
  if (!pullOnly) {
    for (const action of ordered) {
      const issue = githubTargetFromAction(action, false);
      if (issue) return issue;
    }
  }
  return undefined;
}

function resolveLinearTarget(context: RunContext, data: Pick<OutwardData, 'actions' | 'session'>): string | undefined {
  const item = context.subject?.item;
  if (item?.app === 'linear' && item.refs.issue) return item.refs.issue;
  const fromClaim = context.subject?.claim?.checks.find((check) => check.args.issue && linearIssuePattern.test(check.args.issue));
  if (fromClaim?.args.issue) return fromClaim.args.issue;
  const ordered = [...data.actions].sort((a, b) => b.at - a.at);
  const sessionLinear = ordered.find((action) => action.app === 'linear' && action.refs.issue);
  if (sessionLinear?.refs.issue) return sessionLinear.refs.issue;
  // Linked Linear issue referenced in branch name, PR title, or action text (e.g. feat/ENG-214-checkout).
  const candidates = [
    item?.refs.branch,
    context.subject?.session?.branch,
    data.session?.branch,
    item?.title,
    item?.content,
    ...ordered.map((action) => `${action.refs.branch ?? ''} ${action.title}`),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const keys = extractLinearIssueKeys(candidate);
    if (keys.length) return keys[0];
  }
  return undefined;
}

async function githubWriteToken(connection: OutwardData['github'], repo: string): Promise<{ token: string } | { error: string }> {
  if (!connection) return { error: 'GitHub isn’t connected in this workspace.' };
  try { return { token: await githubAccess(connection, repo, 'write') }; }
  catch (error) { return { error: errorMessage(error, 'Reno couldn’t get write access to GitHub.') }; }
}

// ---------------------------------------------------------------------------------------------
// 1. Call a Webhook (Signed HMAC-SHA256 JSON HTTP POST)

export async function signWebhook(secret: string, timestamp: number, rawBody: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${rawBody}`));
  const hex = [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `t=${timestamp},v1=${hex}`;
}

async function buildWebhookPayload(ctx: ActionCtx, context: ContextOf<'act.webhook'>, data: DeliveryData, now: number) {
  const { run, node, scope, subject } = context;
  const rules = data.settings.redactions;
  const scrub = (value: string) => redact(value, rules);
  const composed = composeMessage(context, data);
  let summary = '';
  let url = fallbackRenoUrl(context);
  if (typeof composed !== 'string') {
    const picked = node.settings.format === 'short' ? { ...composed, parts: composed.short } : composed;
    const rendered = withLines(await renderMessage(ctx, scope, picked, undefined, rules), runLines(run, data), rules);
    summary = renderedToPlainText(rendered);
    url = rendered.url ?? url;
  }
  const values = messageValues(context, data);
  const customNote = node.settings.note.trim()
    ? fillMessage(node.settings.note.trim(), values).map((segment) => segment.link ? (url ?? segment.text) : scrub(segment.text)).join('')
    : undefined;
  const session = subject?.session ?? data.session;
  const sessionId = run.event.type === 'session' ? run.event.sessionId : subject?.item?.sessionId;
  const item = subject?.item;
  const claim = subject?.claim;
  const detailed = node.settings.format === 'detailed';
  const sortedActions = run.event.type === 'session'
    ? [...data.actions].sort((a, b) => a.at - b.at)
    : data.actions;

  return {
    version: '2026-01',
    event: run.event.type,
    sentAt: new Date(now).toISOString(),
    deliveryId: `${run._id}:${node.id}`,
    workflow: { id: run.workflowId, name: run.workflowName },
    workspace: { name: data.name },
    ...(customNote ? { message: customNote } : {}),
    ...(summary ? { summary } : {}),
    ...(url ? { url } : {}),
    findings: data.findings.map(scrub),
    ...(session || sessionId ? {
      session: {
        ...(sessionId ? { id: sessionId } : {}),
        ...(session?.repo ? { repo: session.repo } : {}),
        ...(session?.branch ? { branch: session.branch } : {}),
        ...(session?.folder ? { folder: session.folder } : {}),
        ...(session?.startedAt ? { startedAt: session.startedAt } : {}),
        ...(session?.endedAt ? { endedAt: session.endedAt } : {}),
        ...(session?.startedAt ? { duration: formatSessionDuration(session.startedAt, session.endedAt) } : {}),
        ...(run.event.type === 'session' ? {
          actionCount: data.actions.length,
          attentionCount: data.actions.filter((action) => Boolean(attentionReason(action))).length,
        } : {}),
      },
    } : {}),
    ...(item ? {
      item: {
        id: item.id,
        app: item.app,
        type: item.type,
        title: scrub(displayTitle(item)),
        ...(item.destination ? { destination: scrub(item.destination) } : {}),
        result: item.result,
        agent: agentName(item),
        at: item.at,
        ...(item.refs.repo ? { repo: item.refs.repo } : {}),
        ...(item.refs.branch ? { branch: item.refs.branch } : {}),
        ...(item.refs.pr ? { pr: item.refs.pr } : {}),
        ...(item.refs.issue ? { issue: item.refs.issue } : {}),
        ...(item.refs.url && scrub(item.refs.url) === item.refs.url ? { url: item.refs.url } : {}),
        ...(attentionReason(item) ? { attentionReason: scrub(attentionReason(item)!) } : {}),
        reviewed: Boolean(item.reviewed),
        undone: Boolean(item.undone),
      },
    } : {}),
    ...(claim ? {
      claim: {
        id: claim.id,
        quote: scrub(claim.quote),
        state: claim.state,
        stateLabel: claimStateLabels[claim.state],
        ...(correctionFor(claim, data.time) ? { correction: scrub(correctionFor(claim, data.time)!) } : {}),
      },
    } : {}),
    ...(detailed && sortedActions.length > 0 ? {
      actions: sortedActions.slice(0, 100).map((action) => ({
        id: action.id,
        app: action.app,
        type: action.type,
        title: scrub(displayTitle(action)),
        ...(action.destination ? { destination: scrub(action.destination) } : {}),
        result: action.result,
        agent: agentName(action),
        at: action.at,
        ...(action.refs.url && scrub(action.refs.url) === action.refs.url ? { url: action.refs.url } : {}),
        ...(attentionReason(action) ? { attentionReason: scrub(attentionReason(action)!) } : {}),
        reviewed: Boolean(action.reviewed),
        undone: Boolean(action.undone),
      })),
    } : {}),
  };
}

export async function previewWebhook(ctx: ActionCtx, context: ContextOf<'act.webhook'>, data: DeliveryData): Promise<{ summary: string; preview: string } | { failed: string }> {
  const urlIssue = webhookUrlProblem(context.node.settings.url);
  if (urlIssue) return { failed: urlIssue };
  const payload = await buildWebhookPayload(ctx, context, data, Date.now());
  const signed = Boolean(context.node.settings.signingSecret);
  const host = new URL(context.node.settings.url.trim()).host;
  return {
    summary: `Would POST ${signed ? 'signed ' : ''}JSON payload to ${host}:`,
    preview: JSON.stringify(payload, null, 2).slice(0, 4000),
  };
}

export async function runWebhookStep(ctx: ActionCtx, context: ContextOf<'act.webhook'>): Promise<StepReply> {
  const { run, node, scope } = context;
  const url = node.settings.url.trim();
  const urlIssue = webhookUrlProblem(url);
  if (urlIssue) return failed(urlIssue);
  const data: DeliveryData = await ctx.runQuery(internal.workflows.steps.deliveryData, { runId: run._id });
  const key = `wf:${run.workflowId}:${node.id}:${eventTopic(run.event)}`;
  const reservation = await ctx.runMutation(internal.notifications.delivery.reserveNotification, { userId: scope.userId, key });
  if (!reservation) return done('Already sent webhook for this event.');

  const now = Date.now();
  const timestamp = Math.floor(now / 1000);
  const payload = await buildWebhookPayload(ctx, context, data, now);
  const rawBody = JSON.stringify(payload);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'Reno-Workflows/1.0',
    'X-Reno-Event': run.event.type,
    'X-Reno-Delivery': `${run._id}:${node.id}`,
    'X-Reno-Timestamp': String(timestamp),
  };
  if (node.settings.signingSecret) {
    headers['X-Reno-Signature-256'] = await signWebhook(node.settings.signingSecret, timestamp, rawBody);
  }

  const host = new URL(url).host;
  try {
    const response = await fetch(url, { method: 'POST', headers, body: rawBody, redirect: 'error', signal: AbortSignal.timeout(8_000) });
    if (response.ok) return done(`Sent webhook to ${host} (HTTP ${response.status}).`);
    if (response.status === 429 || response.status >= 500) {
      await ctx.runMutation(internal.notifications.delivery.releaseNotification, { reservation });
      return later(parseRetryAfter(response.headers.get('Retry-After')), `Webhook ${host} returned HTTP ${response.status}. Retrying shortly.`);
    }
    return failed(`Webhook ${host} rejected the request (HTTP ${response.status}).`);
  } catch {
    await ctx.runMutation(internal.notifications.delivery.releaseNotification, { reservation });
    return later(30_000, `Couldn’t reach webhook ${host}. Retrying shortly.`);
  }
}

// ---------------------------------------------------------------------------------------------
// 2. Comment on Linked GitHub PR/Issue and/or Linear Issue

type CommentPlan = {
  github?: GithubTarget;
  linear?: string;
  body: string;
};

async function planComment(ctx: ActionCtx, context: ContextOf<'act.comment'>, data: OutwardData): Promise<{ ok: true; plan: CommentPlan } | { ok: false; status: 'failed' | 'skipped'; message: string }> {
  const { node, run, scope } = context;
  const { target, note, includeSummary } = node.settings;
  if (!includeSummary && !note.trim()) return { ok: false, status: 'failed', message: 'Write a comment, or include Reno’s summary.' };
  if ((target === 'github' || target === 'both') && !data.github) return { ok: false, status: 'failed', message: 'GitHub isn’t connected in this workspace.' };
  if ((target === 'linear' || target === 'both') && !data.linear) return { ok: false, status: 'failed', message: 'Linear isn’t connected in this workspace.' };
  if (target === 'auto' && !data.github && !data.linear) return { ok: false, status: 'failed', message: 'Connect GitHub or Linear to post comments.' };

  const gh = resolveGithubTarget(context, data.actions, false);
  const lin = resolveLinearTarget(context, data);
  let pickGithub: GithubTarget | undefined;
  let pickLinear: string | undefined;
  if (target === 'github') {
    pickGithub = gh;
  } else if (target === 'linear') {
    pickLinear = lin;
  } else if (target === 'both') {
    pickGithub = gh;
    pickLinear = lin;
  } else {
    // Auto: on a session event post to every linked target whose integration is connected;
    // on an item/claim event prefer the item's own platform, falling back to any linked target.
    if (run.event.type === 'session') {
      if (gh && data.github) pickGithub = gh;
      if (lin && data.linear) pickLinear = lin;
    } else if (context.subject?.item?.app === 'linear' && lin && data.linear) {
      pickLinear = lin;
    } else if (context.subject?.item?.app === 'github' && gh && data.github) {
      pickGithub = gh;
    } else {
      if (gh && data.github) pickGithub = gh;
      if (lin && data.linear) pickLinear = lin;
    }
  }

  if (!pickGithub && !pickLinear) {
    const hint = target === 'github' ? 'No linked GitHub pull request or issue was found for this event.'
      : target === 'linear' ? 'No linked Linear issue was found for this event.'
        : 'No linked GitHub pull request, issue, or Linear issue was found for this event.';
    return { ok: false, status: 'skipped', message: hint };
  }

  let summaryMarkdown = '';
  let linkUrl = fallbackRenoUrl(context);
  if (includeSummary) {
    const composed = composeMessage(context, { name: data.name, actions: data.actions, partial: false, session: data.session, time: data.time });
    if (typeof composed !== 'string') {
      const rendered = withLines(await renderMessage(ctx, scope, composed, undefined, data.redactions), runLines(run, data), data.redactions);
      summaryMarkdown = renderedToMarkdown(rendered);
      linkUrl = rendered.url ?? linkUrl;
    }
  }
  const values = messageValues(context, { name: data.name, actions: data.actions, session: data.session, time: data.time });
  const customMarkdown = note.trim() ? segmentsToMarkdown(fillMessage(note.trim(), values), linkUrl, data.redactions) : '';
  const body = [customMarkdown, summaryMarkdown].filter(Boolean).join('\n\n').slice(0, 60_000);
  if (!body) return { ok: false, status: 'skipped', message: 'There was nothing to comment for this event.' };
  return { ok: true, plan: { github: pickGithub, linear: pickLinear, body } };
}

function targetLabels(plan: Pick<CommentPlan, 'github' | 'linear'>): string[] {
  const labels: string[] = [];
  if (plan.github) labels.push(`GitHub ${plan.github.repo}#${plan.github.number}`);
  if (plan.linear) labels.push(`Linear ${plan.linear}`);
  return labels;
}

export async function previewComment(ctx: ActionCtx, context: ContextOf<'act.comment'>, data: OutwardData): Promise<{ summary: string; preview: string } | { skipped: string } | { failed: string }> {
  const planned = await planComment(ctx, context, data);
  if (!planned.ok) return planned.status === 'failed' ? { failed: planned.message } : { skipped: planned.message };
  return {
    summary: `Would comment on ${targetLabels(planned.plan).join(' and ')}:`,
    preview: planned.plan.body.slice(0, 4000),
  };
}

export async function runCommentStep(ctx: ActionCtx, context: ContextOf<'act.comment'>): Promise<StepReply> {
  const { run, node, scope } = context;
  const data: OutwardData = await ctx.runQuery(internal.workflows.steps.outwardData, { runId: run._id });
  const planned = await planComment(ctx, context, data);
  if (!planned.ok) return planned.status === 'failed' ? failed(planned.message) : skipped(planned.message);

  const posted: string[] = [];
  const already: string[] = [];

  if (planned.plan.github) {
    const { repo, number } = planned.plan.github;
    const access = await githubWriteToken(data.github, repo);
    if ('error' in access) return failed(access.error);
    const key = `wf:${run.workflowId}:${node.id}:${eventTopic(run.event)}:github:${repo}#${number}`;
    const reservation = await ctx.runMutation(internal.notifications.delivery.reserveNotification, { userId: scope.userId, key });
    if (!reservation) {
      already.push(`GitHub ${repo}#${number}`);
    } else {
      try {
        const reply = await github(`repos/${repoPath(repo)}/issues/${number}/comments`, { token: access.token, json: { body: planned.plan.body } });
        if (reply.status === 201 || reply.ok) {
          posted.push(`GitHub ${repo}#${number}`);
        } else if (reply.status === 429 || reply.status >= 500) {
          await ctx.runMutation(internal.notifications.delivery.releaseNotification, { reservation });
          return later(parseRetryAfter(reply.headers.get('Retry-After')), `GitHub asked Reno to slow down while commenting on ${repo}#${number}. Retrying shortly.`);
        } else {
          return failed(`GitHub couldn’t comment on ${repo}#${number} (HTTP ${reply.status}). Check write permissions for issues and pull requests.`);
        }
      } catch {
        await ctx.runMutation(internal.notifications.delivery.releaseNotification, { reservation });
        return later(30_000, `Couldn’t reach GitHub to comment on ${repo}#${number}. Retrying shortly.`);
      }
    }
  }

  if (planned.plan.linear) {
    const issueKey = planned.plan.linear;
    if (!data.linear) return failed('Linear isn’t connected in this workspace.');
    let token: string;
    try { token = await decrypt(data.linear.encryptedToken); }
    catch { return failed('Reno couldn’t read the Linear token. Reconnect Linear.'); }
    const key = `wf:${run.workflowId}:${node.id}:${eventTopic(run.event)}:linear:${issueKey.toUpperCase()}`;
    const reservation = await ctx.runMutation(internal.notifications.delivery.reserveNotification, { userId: scope.userId, key });
    if (!reservation) {
      already.push(`Linear ${issueKey}`);
    } else {
      try {
        const lookup = await linear(token, 'query RenoIssueId($id: String!) { issue(id: $id) { id identifier } }', { id: issueKey }, readRetry);
        if (lookup.status === 429 || lookup.status >= 500) {
          await ctx.runMutation(internal.notifications.delivery.releaseNotification, { reservation });
          return later(parseRetryAfter(lookup.headers.get('Retry-After')), `Linear asked Reno to slow down. Retrying shortly.`);
        }
        const lookupJson = await jsonBody(lookup) as { data?: { issue?: { id?: string; identifier?: string } } } | null;
        const issueId = lookupJson?.data?.issue?.id;
        if (!issueId) {
          // If the key came from text/branch inference and doesn't exist in Linear, skip gracefully when GitHub succeeded.
          await ctx.runMutation(internal.notifications.delivery.releaseNotification, { reservation });
          if (posted.length) return done(`Commented on ${posted.join(' and ')} (Linear ${issueKey} wasn’t found).`);
          return skipped(`Linear couldn’t find issue ${issueKey}.`);
        }
        const created = await linear(token,
          'mutation RenoWorkflowComment($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success comment { url } } }',
          { issueId, body: planned.plan.body });
        if (created.status === 429 || created.status >= 500) {
          await ctx.runMutation(internal.notifications.delivery.releaseNotification, { reservation });
          return later(parseRetryAfter(created.headers.get('Retry-After')), `Linear asked Reno to slow down. Retrying shortly.`);
        }
        const createdJson = await jsonBody(created) as { data?: { commentCreate?: { success?: boolean } } } | null;
        if (!createdJson?.data?.commentCreate?.success) {
          return failed(`Linear didn’t accept the comment on ${issueKey}. Check that your Linear connection can comment.`);
        }
        posted.push(`Linear ${lookupJson?.data?.issue?.identifier ?? issueKey}`);
      } catch {
        await ctx.runMutation(internal.notifications.delivery.releaseNotification, { reservation });
        return later(30_000, `Couldn’t reach Linear to comment on ${issueKey}. Retrying shortly.`);
      }
    }
  }

  if (posted.length) return done(`Commented on ${posted.join(' and ')}.`);
  if (already.length) return done(`Already commented on ${already.join(' and ')} for this event.`);
  return skipped('Nothing was commented.');
}

// ---------------------------------------------------------------------------------------------
// 3. Request PR Reviewers / CODEOWNERS

type PullInfo = {
  state?: string;
  merged?: boolean;
  draft?: boolean;
  node_id?: string;
  user?: { login?: string };
  base?: { ref?: string };
  requested_reviewers?: { login?: string }[];
  requested_teams?: { slug?: string }[];
};

async function readCodeownersFile(token: string, repo: string, baseRef?: string): Promise<string | undefined> {
  const ref = baseRef ? `?ref=${encodeURIComponent(baseRef)}` : '';
  for (const path of ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']) {
    const reply = await github(`repos/${repoPath(repo)}/contents/${path}${ref}`, { token, retry: readRetry });
    if (reply.status === 404) continue;
    if (!reply.ok) return undefined;
    const body = await jsonBody(reply) as { content?: string; encoding?: string } | null;
    if (typeof body?.content === 'string') {
      try {
        return body.encoding === 'base64' ? atob(body.content.replace(/\s+/g, '')) : body.content;
      } catch { return undefined; }
    }
  }
  return undefined;
}

export function previewGithubRequestReview(context: ContextOf<'act.github_request_review'>, data: OutwardData): { summary: string } | { skipped: string } | { failed: string } {
  if (!data.github) return { failed: 'GitHub isn’t connected in this workspace.' };
  const target = resolveGithubTarget(context, data.actions, true);
  if (!target) return { skipped: 'No GitHub pull request was found for this event.' };
  const { reviewers, teamReviewers, useCodeowners } = context.node.settings;
  const parts = [
    ...reviewers.map((r) => `@${normalizeGithubReviewer(r)}`),
    ...teamReviewers.map((t) => `team:${normalizeGithubTeam(t)}`),
    ...(useCodeowners ? ['CODEOWNERS matches'] : []),
  ];
  if (!parts.length) return { failed: 'Add at least one reviewer or team, or match CODEOWNERS.' };
  return { summary: `Would request review on ${target.repo}#${target.number} from ${parts.join(', ')}.` };
}

export async function runGithubRequestReviewStep(ctx: ActionCtx, context: ContextOf<'act.github_request_review'>): Promise<StepReply> {
  const { run, node, scope } = context;
  const data: OutwardData = await ctx.runQuery(internal.workflows.steps.outwardData, { runId: run._id });
  const target = resolveGithubTarget(context, data.actions, true);
  if (!target) return skipped('No GitHub pull request was found for this event.');
  const { repo, number: pr } = target;
  const access = await githubWriteToken(data.github, repo);
  if ('error' in access) return failed(access.error);

  const pullReply = await github(`repos/${repoPath(repo)}/pulls/${pr}`, { token: access.token, retry: readRetry });
  if (pullReply.status === 404) return skipped(`GitHub couldn’t find ${repo}#${pr}.`);
  if (!pullReply.ok) return failed(`GitHub couldn’t read ${repo}#${pr} (HTTP ${pullReply.status}).`);
  const pull = await jsonBody(pullReply) as PullInfo | null;
  if (!pull) return failed(`GitHub returned an empty response for ${repo}#${pr}.`);
  if (pull.merged) return skipped(`${repo}#${pr} is already merged.`);
  if (pull.state === 'closed') return skipped(`${repo}#${pr} is closed.`);

  const wantedUsers = new Map<string, string>();
  const wantedTeams = new Map<string, string>();
  for (const reviewer of node.settings.reviewers) {
    const clean = normalizeGithubReviewer(reviewer);
    if (clean) wantedUsers.set(clean.toLowerCase(), clean);
  }
  for (const team of node.settings.teamReviewers) {
    const clean = normalizeGithubTeam(team);
    if (clean) wantedTeams.set(clean.toLowerCase(), clean);
  }

  let codeownersMatched = 0;
  if (node.settings.useCodeowners) {
    const [filesReply, codeownersText] = await Promise.all([
      github(`repos/${repoPath(repo)}/pulls/${pr}/files?per_page=100`, { token: access.token, retry: readRetry }),
      readCodeownersFile(access.token, repo, pull.base?.ref),
    ]);
    const filesBody = filesReply.ok ? await jsonBody(filesReply) : null;
    const changedFiles = Array.isArray(filesBody)
      ? filesBody.flatMap((entry) => entry && typeof entry === 'object' && 'filename' in entry && typeof entry.filename === 'string' ? [entry.filename] : [])
      : [];
    if (codeownersText && changedFiles.length) {
      const matched = parseCodeowners(codeownersText, changedFiles, repo.split('/')[0]);
      for (const user of matched.reviewers) wantedUsers.set(user.toLowerCase(), user);
      for (const team of matched.teamReviewers) wantedTeams.set(team.toLowerCase(), team);
      codeownersMatched = matched.reviewers.length + matched.teamReviewers.length;
    }
  }

  // GitHub rejects requesting review from the PR author with 422.
  const author = pull.user?.login?.toLowerCase();
  if (author) wantedUsers.delete(author);

  const existingUsers = new Set((pull.requested_reviewers ?? []).map((u) => u.login?.toLowerCase()).filter(Boolean));
  const existingTeams = new Set((pull.requested_teams ?? []).map((t) => t.slug?.toLowerCase()).filter(Boolean));
  const reviewers = [...wantedUsers.entries()].filter(([lower]) => !existingUsers.has(lower)).map(([, login]) => login);
  const teamReviewers = [...wantedTeams.entries()].filter(([lower]) => !existingTeams.has(lower)).map(([, slug]) => slug);

  if (!reviewers.length && !teamReviewers.length) {
    if (wantedUsers.size || wantedTeams.size) return done(`Reviewers were already requested on ${repo}#${pr}.`);
    return skipped(node.settings.useCodeowners && !codeownersMatched
      ? `No CODEOWNERS matched the changed files on ${repo}#${pr}.`
      : `No eligible reviewers to request on ${repo}#${pr}.`);
  }

  const key = `wf:${run.workflowId}:${node.id}:${eventTopic(run.event)}:review:${repo}#${pr}`;
  const reservation = await ctx.runMutation(internal.notifications.delivery.reserveNotification, { userId: scope.userId, key });
  if (!reservation) return done(`Already requested reviewers on ${repo}#${pr} for this event.`);

  try {
    const reply = await github(`repos/${repoPath(repo)}/pulls/${pr}/requested_reviewers`, {
      token: access.token,
      json: {
        ...(reviewers.length ? { reviewers } : {}),
        ...(teamReviewers.length ? { team_reviewers: teamReviewers } : {}),
      },
    });
    if (reply.ok) {
      const requested = [...reviewers.map((r) => `@${r}`), ...teamReviewers.map((t) => `@${repo.split('/')[0]}/${t}`)];
      return done(`Requested review on ${repo}#${pr} from ${requested.join(', ')}.`);
    }
    if (reply.status === 429 || reply.status >= 500) {
      await ctx.runMutation(internal.notifications.delivery.releaseNotification, { reservation });
      return later(parseRetryAfter(reply.headers.get('Retry-After')), `GitHub asked Reno to slow down while requesting reviewers on ${repo}#${pr}. Retrying shortly.`);
    }
    const errBody = await jsonBody(reply) as { message?: string } | null;
    return failed(`GitHub couldn’t request reviewers on ${repo}#${pr}: ${errBody?.message ?? `HTTP ${reply.status}`}.`);
  } catch {
    await ctx.runMutation(internal.notifications.delivery.releaseNotification, { reservation });
    return later(30_000, `Couldn’t reach GitHub to request reviewers on ${repo}#${pr}. Retrying shortly.`);
  }
}

// ---------------------------------------------------------------------------------------------
// 4. Convert PR to Draft (GitHub GraphQL convertPullRequestToDraft + optional reason comment)

export const convertToDraftMutation = `
  mutation RenoConvertPullRequestToDraft($pullRequestId: ID!) {
    convertPullRequestToDraft(input: { pullRequestId: $pullRequestId }) {
      pullRequest { id number isDraft url }
    }
  }
`;

export function previewGithubDraftPr(context: ContextOf<'act.github_draft_pr'>, data: OutwardData): { summary: string; preview?: string } | { skipped: string } | { failed: string } {
  if (!data.github) return { failed: 'GitHub isn’t connected in this workspace.' };
  const target = resolveGithubTarget(context, data.actions, true);
  if (!target) return { skipped: 'No GitHub pull request was found for this event.' };
  const note = context.node.settings.note.trim();
  if (!note) return { summary: `Would convert ${target.repo}#${target.number} to draft.` };
  const values = messageValues(context, { name: data.name, actions: data.actions, session: data.session, time: data.time });
  const comment = segmentsToMarkdown(fillMessage(note, values), fallbackRenoUrl(context), data.redactions);
  return {
    summary: `Would convert ${target.repo}#${target.number} to draft and post comment:`,
    preview: comment.slice(0, 4000),
  };
}

export async function runGithubDraftPrStep(ctx: ActionCtx, context: ContextOf<'act.github_draft_pr'>): Promise<StepReply> {
  const { run, node, scope } = context;
  const data: OutwardData = await ctx.runQuery(internal.workflows.steps.outwardData, { runId: run._id });
  const target = resolveGithubTarget(context, data.actions, true);
  if (!target) return skipped('No GitHub pull request was found for this event.');
  const { repo, number: pr } = target;
  const access = await githubWriteToken(data.github, repo);
  if ('error' in access) return failed(access.error);

  const pullReply = await github(`repos/${repoPath(repo)}/pulls/${pr}`, { token: access.token, retry: readRetry });
  if (pullReply.status === 404) return skipped(`GitHub couldn’t find ${repo}#${pr}.`);
  if (!pullReply.ok) return failed(`GitHub couldn’t read ${repo}#${pr} (HTTP ${pullReply.status}).`);
  const pull = await jsonBody(pullReply) as PullInfo | null;
  if (!pull) return failed(`GitHub returned an empty response for ${repo}#${pr}.`);
  if (pull.merged) return skipped(`${repo}#${pr} is already merged, so it can’t be converted to a draft.`);
  if (pull.state === 'closed') return skipped(`${repo}#${pr} is closed, so it can’t be converted to a draft.`);
  if (pull.draft) return done(`${repo}#${pr} is already a draft.`);
  if (!pull.node_id) return failed(`GitHub didn’t return a node ID for ${repo}#${pr}.`);

  const key = `wf:${run.workflowId}:${node.id}:${eventTopic(run.event)}:draft:${repo}#${pr}`;
  const reservation = await ctx.runMutation(internal.notifications.delivery.reserveNotification, { userId: scope.userId, key });
  if (!reservation) return done(`Already converted ${repo}#${pr} to draft for this event.`);

  try {
    const reply = await githubGraphql(convertToDraftMutation, { pullRequestId: pull.node_id }, { token: access.token });
    if (reply.status === 429 || reply.status >= 500) {
      await ctx.runMutation(internal.notifications.delivery.releaseNotification, { reservation });
      return later(parseRetryAfter(reply.headers.get('Retry-After')), `GitHub asked Reno to slow down while converting ${repo}#${pr} to draft. Retrying shortly.`);
    }
    const body = await jsonBody(reply) as {
      data?: { convertPullRequestToDraft?: { pullRequest?: { isDraft?: boolean } } };
      errors?: { message?: string }[];
    } | null;
    if (!reply.ok || body?.errors?.length || !body?.data?.convertPullRequestToDraft?.pullRequest?.isDraft) {
      const reason = body?.errors?.[0]?.message ?? `HTTP ${reply.status}`;
      return failed(`GitHub couldn’t convert ${repo}#${pr} to draft: ${reason}.`);
    }
  } catch {
    await ctx.runMutation(internal.notifications.delivery.releaseNotification, { reservation });
    return later(30_000, `Couldn’t reach GitHub to convert ${repo}#${pr} to draft. Retrying shortly.`);
  }

  let commented = false;
  const note = node.settings.note.trim();
  if (note) {
    const values = messageValues(context, { name: data.name, actions: data.actions, session: data.session, time: data.time });
    const commentBody = segmentsToMarkdown(fillMessage(note, values), fallbackRenoUrl(context), data.redactions);
    if (commentBody) {
      try {
        const commentReply = await github(`repos/${repoPath(repo)}/issues/${pr}/comments`, { token: access.token, json: { body: commentBody } });
        commented = commentReply.status === 201 || commentReply.ok;
      } catch { /* PR is already converted to draft; don't fail the step over the optional note. */ }
    }
  }

  return done(`Converted ${repo}#${pr} to draft${commented ? ' and posted a comment' : ''}.`);
}
