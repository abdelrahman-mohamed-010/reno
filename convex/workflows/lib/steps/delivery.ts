// Sending a Slack message or an email about the event. The message comes from the event (an alert, a claim with its
// evidence and correction, a session summary or a digest), never from AI. Each one is sent once per event and topic:
// when the agent repeats a statement, its repeats share one message.
import type { ActionCtx } from '../../../_generated/server';
import { internal } from '../../../_generated/api';
import type { Doc } from '../../../_generated/dataModel';
import {
  agentName, attentionReason, claimStateLabels, databaseLabel, displayTitle, eventActionId, eventTopic, fillMessage, formatSessionDuration,
  operationLabel, providerNames, quietHours,
  type Action, type MessageValues, type Provider, type ReaderTime, type Session, type Settings,
} from '../../../../packages/core/index';
import { correctionFor } from '../../../claims/lib/correction';
import type { EmailSender } from '../../../integrations/providers/resend';
import { decrypt } from '../../../model/crypto';
import { emailChannel, slackChannel } from '../../../notifications/lib/channels';
import { renderMessage, withHeadline, withLines, type RenderedMessage } from '../../../notifications/lib/deliver';
import { claimMessage, digestMessage, itemMessage, sessionMessage, type Message } from '../../../notifications/lib/messages';
import { done, failed, later, skipped, type StepReply } from '../runner';
import type { ContextOf, RunContext } from './context';

export const emailMissing = 'Connect Email in Settings → Integrations to send emails.';

export type DeliveryData = {
  settings: Settings; name: string; email?: string; emailEnabled: boolean;
  /** The workspace's Email connection. Without one, email goes from the server's sender. */
  emailSender: (Pick<Doc<'integrations'>, '_id' | 'encryptedToken' | 'error'> & { sender: string }) | null;
  slack: Pick<Doc<'integrations'>, '_id' | 'encryptedToken' | 'team' | 'error'> | null;
  /** The session's actions, or the digest period's. */
  actions: Action[]; partial: boolean;
  /** The session associated with this event, when there is one. */
  session?: Pick<Session, 'repo' | 'branch' | 'folder' | 'startedAt' | 'endedAt'>;
  /** What checks earlier in the run found, in the order they ran. */
  findings: string[];
  /** How the person reads times: a correction names when the message was posted only when the workspace has a time zone. */
  time: ReaderTime;
};

function period(from: number, to: number) {
  const days = Math.round((to - from) / 86_400_000);
  return days <= 1 ? 'the last 24 hours' : `the last ${days} days`;
}

/** What to send for this event, or why there is nothing to send. */
export function composeMessage(context: RunContext, data: Pick<DeliveryData, 'name' | 'actions' | 'partial' | 'session' | 'time'>): Message | string {
  const { run, subject } = context;
  const item = subject?.item;
  switch (run.event.type) {
    case 'claim':
      if (!item || !subject.claim) return 'The claim is no longer current, so there was nothing to send.';
      return claimMessage(data.name, subject.claim, item, data.time);
    case 'action':
      return item ? itemMessage(data.name, item) : 'The item is no longer in Reno, so there was nothing to send.';
    case 'sentry':
      if (!item?.sentryOutcome?.events || item.reviewed) return 'The Sentry issue was reviewed or is quiet again, so there was nothing to send.';
      return itemMessage(data.name, item);
    case 'session':
      return sessionMessage(data.name, run.event.sessionId, data.actions, { session: subject?.session ?? data.session, time: data.time })
        ?? 'Nothing reached shared tools in this session, so there was nothing to send.';
    case 'schedule':
      return digestMessage(data.name, data.actions, period(run.event.since, run.event.at), data.partial);
  }
}

/** The values for the fields in your headline, from the event. Fields the event doesn't have stay empty. */
export function messageValues({ run, subject }: RunContext, data: Pick<DeliveryData, 'name' | 'actions' | 'session' | 'time'>): MessageValues {
  const item = subject?.item;
  const claim = subject?.claim;
  const session = subject?.session ?? data.session;
  const isSession = run.event.type === 'session';
  const sessionAgents = isSession ? [...new Set(data.actions.map((action) => agentName(action)))].join(', ') || undefined : undefined;
  return {
    workflow: run.workflowName, workspace: data.name,
    app: item && (item.app === 'database' ? databaseLabel(item.refs) : item.app === 'operations' ? operationLabel(item.refs) : providerNames[item.app as Provider] ?? 'another app'), title: item && displayTitle(item), where: item?.destination || undefined,
    repository: item?.refs.repo ?? claim?.checks.find((check) => check.args.repo)?.args.repo ?? session?.repo ?? session?.folder,
    agent: item ? agentName(item) : sessionAgents,
    branch: item?.refs.branch ?? session?.branch,
    action_count: isSession ? String(data.actions.length) : undefined,
    attention_count: isSession ? String(data.actions.filter((action) => Boolean(attentionReason(action))).length) : undefined,
    duration: isSession ? formatSessionDuration(session?.startedAt, session?.endedAt) : undefined,
    claim: claim?.quote, result: claim && claimStateLabels[claim.state], correction: claim && correctionFor(claim, data.time),
  };
}

/** What earlier steps in this run found and changed, so the message says why it was sent. */
export const runLines = (run: RunContext['run'], data: Pick<DeliveryData, 'findings'>) => [
  ...data.findings.map((finding) => `Reno checked: ${finding}`),
  ...(run.changes ?? []).map((change) => `What Reno did: ${change.label}`),
];

const compose = composeMessage;

/**
 * The message a step would send, as text, without sending it: for a test run (workflows/test.ts). The same composing,
 * format, headline and lines as a real send.
 */
export async function previewDelivery(ctx: ActionCtx, context: ContextOf<'act.slack' | 'act.email'>, data: DeliveryData): Promise<{ text: string } | { skipped: string }> {
  const composed = compose(context, data);
  if (typeof composed === 'string') return { skipped: composed };
  const rules = data.settings.redactions;
  const message = context.node.settings.format === 'short' ? { ...composed, parts: composed.short } : composed;
  const headline = fillMessage(context.node.settings.note.trim(), messageValues(context, data));
  const rendered = withLines(withHeadline(await renderMessage(ctx, context.scope, message, undefined, rules), headline, rules), runLines(context.run, data), rules);
  return { text: rendered.parts.map(({ text }) => text).join('').slice(0, 4000) };
}

export async function runDeliveryStep(ctx: ActionCtx, context: ContextOf<'act.slack' | 'act.email'>): Promise<StepReply> {
  const { run, node, scope } = context;
  const data: DeliveryData = await ctx.runQuery(internal.workflows.steps.deliveryData, { runId: run._id });
  const rules = data.settings.redactions;
  if (node.settings.quietHours === 'wait') {
    const quiet = quietHours(data.settings, Date.now());
    if (quiet.quiet) return later(quiet.endsAt - Date.now(), 'Waiting until quiet hours end.');
  }
  const composed = compose(context, data);
  if (typeof composed === 'string') return skipped(composed);
  // Short: one line and the link. Your headline and what earlier steps found still come with it.
  const message = node.settings.format === 'short' ? { ...composed, parts: composed.short } : composed;
  const headline = fillMessage(node.settings.note.trim(), messageValues(context, data));
  const finish = (rendered: RenderedMessage) => withLines(withHeadline(rendered, headline, rules), runLines(run, data), rules);
  const key = `wf:${run.workflowId}:${node.id}:${eventTopic(run.event)}`;

  if (node.type === 'act.email') {
    if (!data.emailEnabled) return failed(emailMissing);
    if (!data.email) return failed('Your Reno account has no email address to send to.');
    const own = data.emailSender;
    let sender: EmailSender | undefined;
    if (own) {
      try { sender = { key: await decrypt(own.encryptedToken), from: own.sender }; }
      catch { return failed('Reno couldn’t read the Resend API key. Connect Email again.'); }
    }
    const reservation = await ctx.runMutation(internal.notifications.delivery.reserveNotification, { userId: scope.userId, key });
    if (!reservation) return done('Already sent for this event.');
    try {
      await emailChannel.send(data.email, finish(await renderMessage(ctx, scope, message, undefined, rules)), sender);
    } catch (error) {
      const wait = emailChannel.retryAfter(error);
      if (wait === undefined) {
        const failure = emailChannel.failure(error, Boolean(own));
        if (own) await ctx.runMutation(internal.integrations.connections.setStatus, { id: own._id, encryptedToken: own.encryptedToken, error: failure });
        return failed(failure);
      }
      await ctx.runMutation(internal.notifications.delivery.releaseNotification, { reservation });
      return later(wait, 'The email service asked Reno to slow down. Trying again shortly.');
    }
    if (own?.error) await ctx.runMutation(internal.integrations.connections.setStatus, { id: own._id, encryptedToken: own.encryptedToken });
    return done('Emailed you.');
  }

  const to = node.settings.to;
  if (!to) return failed('Choose where to send the message.');
  const slack = data.slack;
  if (!slack) return failed('Slack isn’t connected in this workspace. Connect Slack to send this.');
  if (to.team && slack.team && to.team !== slack.team) return failed('Slack was reconnected to another workspace. Choose the destination again.');
  let token: string;
  try { token = await decrypt(slack.encryptedToken); }
  catch { return failed('Reno couldn’t read the Slack token. Reconnect Slack.'); }
  const reservation = await ctx.runMutation(internal.notifications.delivery.reserveNotification, { userId: scope.userId, key });
  if (!reservation) return done('Already sent for this event.');
  const actionId = eventActionId(run.event);
  const thread = node.settings.inThread && actionId
    ? await ctx.runQuery(internal.notifications.delivery.threadFor, { userId: scope.userId, actionId, target: to.id }) : null;
  try {
    const sent = await slackChannel.send(token, { kind: to.kind, id: to.id }, finish(await renderMessage(ctx, scope, message, token, rules)), thread ?? undefined);
    await ctx.runMutation(internal.notifications.delivery.saveDelivery, { userId: scope.userId, reservation, target: to.id, channel: sent.channel, ts: sent.ts, actionId });
  } catch (error) {
    const wait = slackChannel.retryAfter(error);
    if (wait !== undefined) {
      await ctx.runMutation(internal.notifications.delivery.releaseNotification, { reservation });
      return later(wait, 'Slack asked Reno to slow down. Trying again shortly.');
    }
    // Not retried: a send that timed out may have reached Slack. The connection shows the problem in Settings.
    await ctx.runMutation(internal.integrations.connections.setStatus, { id: slack._id, encryptedToken: slack.encryptedToken, error: slackChannel.failure });
    return failed(slackChannel.failure);
  }
  if (slack.error) await ctx.runMutation(internal.integrations.connections.setStatus, { id: slack._id, encryptedToken: slack.encryptedToken });
  return done(`Sent to ${to.name}${thread ? ', in the item’s thread' : ''}.`);
}
