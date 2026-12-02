// What Reno's messages say. A message is plain text with captured actions in it; delivery (deliver.ts) turns each
// action into its title and a link before a channel sends it. Never AI-written.
import type { Doc } from '../../_generated/dataModel';
import {
  agentName, attentionReason, checkLabel, claimStateLabels, clockTime, databaseLabel, failureStands, flagReasons, formatSessionDuration,
  operationLabel, providerNames, type Action, type ClaimCheck, type ReaderTime, type Session,
} from '../../../packages/core/index';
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

const appDisplayName = (item: Pick<Action, 'app' | 'refs'>) => {
  if (item.app === 'database') return databaseLabel(item.refs) ?? 'Database';
  if (item.app === 'operations') return operationLabel(item.refs) ?? 'Production';
  if (item.app === 'other') return 'Other';
  return providerNames[item.app];
};

const counted = (actions: Pick<Action, 'app' | 'result'>[]) => {
  const counts = new Map<string, number>();
  for (const item of actions) if (item.result === 'ok') counts.set(item.app, (counts.get(item.app) ?? 0) + 1);
  const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
  return { total, apps: [...counts].map(([app, count]) => `${app}: ${count}`).join(', ') };
};

/** Max timeline bullets included inline in a session summary so Slack's 2,800-char block stays scannable. */
const sessionTimelineMax = 12;

function sessionActionSuffix(item: Action): string {
  if (item.undone) return ' · Undone';
  if (failureStands(item)) return ' · Failed';
  const flags = flagReasons(item);
  if (flags.length) return ` · Needs attention (${flags.map(({ label }) => label).join(', ')})`;
  if (item.reviewed) return ' · Reviewed';
  return '';
}

/**
 * A session's summary: chronological timeline of actions (with clickable links and attention/undo state) in detailed
 * mode, and a single-line summary in short mode. Undefined when nothing reached shared tools.
 */
export function sessionMessage(
  name: string,
  sessionId: string,
  actions: Action[],
  options?: { session?: Pick<Session, 'repo' | 'branch' | 'folder' | 'startedAt' | 'endedAt'>; time?: ReaderTime },
): Message | undefined {
  // Only what went through counts as reaching shared tools; a session where every call failed sends nothing. The timeline
  // still lists the failed calls, marked Failed.
  const reached = actions.filter((item) => item.result === 'ok');
  if (!reached.length) return undefined;
  const ordered = [...actions].sort((a, b) => a.at - b.at);
  const byApp = new Map<string, number>();
  for (const item of reached) {
    const label = appDisplayName(item);
    byApp.set(label, (byApp.get(label) ?? 0) + 1);
  }
  const apps = [...byApp].map(([label, count]) => `${label}: ${count}`).join(', ');
  const attentionCount = ordered.filter((item) => Boolean(attentionReason(item))).length;
  const agents = [...new Set(ordered.map((item) => agentName(item)))].join(', ');
  const session = options?.session;
  const where = [session?.repo ?? session?.folder, session?.branch && `(${session.branch})`].filter(Boolean).join(' ');
  const duration = formatSessionDuration(session?.startedAt, session?.endedAt);
  const heading = [`${name} · Session summary`, agents, where, duration].filter(Boolean).join(' · ');
  const countLine = `${reached.length} action${reached.length === 1 ? '' : 's'} reached shared tools (${apps})`
    + `${attentionCount ? ` · ${attentionCount} need${attentionCount === 1 ? 's' : ''} attention` : ''}.`;

  const parts: MessagePart[] = [`${heading}\n${countLine}\n`];
  for (const item of ordered.slice(0, sessionTimelineMax)) {
    const when = clockTime(item.at, options?.time);
    parts.push(`\n• ${when} · `, item, sessionActionSuffix(item));
  }
  if (ordered.length > sessionTimelineMax) {
    const extra = ordered.length - sessionTimelineMax;
    parts.push(`\n…and ${extra} more action${extra === 1 ? '' : 's'} in Reno.`);
  }
  const shortScope = where ? ` (${where})` : '';
  return {
    subject: `${name} · Session summary${where ? ` · ${where}` : ''}`,
    parts,
    short: [`${name} · Session summary${shortScope}: ${countLine}`],
    path: `/all?session=${encodeURIComponent(sessionId)}`,
  };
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
