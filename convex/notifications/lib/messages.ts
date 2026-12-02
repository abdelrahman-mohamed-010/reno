// What Reno's messages say. A message is plain text with captured actions in it; delivery (deliver.ts) turns each
// action into its title and a link before a channel sends it. Never AI-written.
import type { Doc } from '../../_generated/dataModel';
import { attentionReason, checkLabel, claimStateLabels, type Action, type ClaimCheck, type ReaderTime } from '../../../packages/core/index';
import { correctionFor } from '../../claims/lib/correction';

export type MessagePart = string | Action;
/** A message about something: its parts, a one-line `short` version, and the page in Reno it opens. */
export type Message = { subject: string; parts: MessagePart[]; short: MessagePart[]; path: string };

const itemPath = (item: Action) => `/actions/${encodeURIComponent(item.id)}`;

/** An alert about a captured action: what it was, and why it needs attention when it does. */
export function itemMessage(name: string, item: Action): Message {
  const reason = attentionReason(item);
  return {
    subject: reason ? `${name} · Needs attention` : `${name} · New agent action`,
    parts: [reason ? `${name} · Needs attention\n` : `${name} · `, item, ...(reason ? [`\n${reason}`] : [])],
    short: [`${name} · `, item],
    path: itemPath(item),
  };
}

/**
 * A claim that isn't true or stopped holding: the quote, what failed, what wasn't checked and the correction (none once
 * the claim resolved). `time`: how the person reads times, so the correction names when the message was posted.
 */
export function claimMessage(name: string, claim: Doc<'statements'>, item: Action, time?: ReaderTime): Message {
  const heading = claim.state === 'broke_later' ? 'A claim stopped holding'
    : claim.state === 'false' ? 'A claim didn’t match when sent' : `A claim was checked: ${claimStateLabels[claim.state]}`;
  const failed = claim.checks.filter((check) => check.state === 'fails').map((check) => `• ${check.note ?? checkLabel(check as ClaimCheck)}`);
  const unchecked = claim.checks.filter((check) => check.state === 'unavailable').length;
  const fix = correctionFor(claim, time);
  return {
    subject: `${name} · ${heading}`,
    parts: [
      `${name} · ${heading}\nIn `, item,
      ['', `“${claim.quote}”`, ...failed,
        ...(unchecked ? [`${unchecked} other part${unchecked === 1 ? '' : 's'} couldn’t be checked.`] : []),
        ...(fix ? [`Suggested correction: ${fix}`] : []),
      ].join('\n'),
    ],
    short: [`${name} · ${heading}: “${claim.quote}” in `, item],
    path: itemPath(item),
  };
}

const counted = (actions: Pick<Action, 'app' | 'result'>[]) => {
  const counts = new Map<string, number>();
  for (const item of actions) if (item.result === 'ok') counts.set(item.app, (counts.get(item.app) ?? 0) + 1);
  const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
  return { total, apps: [...counts].map(([app, count]) => `${app}: ${count}`).join(', ') };
};

/** A session's summary. Undefined when nothing reached shared tools. */
export function sessionMessage(name: string, sessionId: string, actions: Action[]): Message | undefined {
  const { total, apps } = counted(actions);
  if (!total) return undefined;
  const text = `${total} action${total === 1 ? '' : 's'} reached shared tools (${apps}).`;
  return { subject: `${name} · Session summary`, parts: [`${name} · Session summary\n${text}`], short: [`${name} · Session summary: ${text}`], path: `/all?session=${encodeURIComponent(sessionId)}` };
}

/** A digest of a period: what agents did, what needs attention and which claims weren't true. */
export function digestMessage(name: string, actions: Action[], period: string, partial: boolean): Message {
  const { total, apps } = counted(actions);
  const attention = actions.filter((item) => attentionReason(item));
  const falseClaims = actions.filter((item) => item.claimState === 'false' || item.claimState === 'broke_later');
  const more = partial ? '+' : '';
  const lines: MessagePart[] = [`${name} · Digest for ${period}\n`,
    total ? `Agents took ${total}${more} action${total === 1 ? '' : 's'} in shared tools (${apps}).` : 'Agents took no actions in shared tools.'];
  lines.push(attention.length ? `\n${attention.length}${more} need${attention.length === 1 ? 's' : ''} attention:` : '\nNothing needs attention.');
  for (const item of attention.slice(0, 5)) lines.push('\n• ', item);
  if (attention.length > 5) lines.push(`\n…and ${attention.length - 5} more.`);
  if (falseClaims.length) lines.push(`\n${falseClaims.length} message${falseClaims.length === 1 ? '' : 's'} had a claim that didn’t match when sent.`);
  const short = `${name} · Digest for ${period}: ${total}${more} action${total === 1 ? '' : 's'}, ${attention.length}${more} need${attention.length === 1 ? 's' : ''} attention`
    + `${falseClaims.length ? `, ${falseClaims.length} with a claim that didn’t match` : ''}.`;
  return { subject: `${name} · Digest for ${period}`, parts: lines, short: [short], path: '/inbox' };
}
