import {
  checkLabel, claimNotes, claimStateLabels, commentOperation, displayTitle, failureStands, itemResolved, openClaimAlarm, plainPreview, postedSecret,
  repeatStands, slackToMarkdown, timesText,
  type Action, type ClaimCheck, type ClaimState,
} from '@reno/core';
import type { Tone } from '@reno/ui';

export type StatusChip = { label: string; tone: Tone; claim?: boolean };

/** What a money or production change risks, in a word. Red only for one that deleted infrastructure. A Terraform apply says nothing. */
export function operationChip(item: Pick<Action, 'app' | 'type'>): StatusChip | undefined {
  if (item.app === 'vercel' && item.type === 'production_deploy') return { label: 'Production', tone: 'warn' };
  if (item.app !== 'operations') return undefined;
  switch (item.type) {
    case 'payment': return { label: 'Money', tone: 'warn' };
    case 'dns_change': return { label: 'DNS', tone: 'warn' };
    case 'release': return { label: 'Published', tone: 'warn' };
    case 'infra_destructive': return { label: 'Deletes', tone: 'bad' };
  }
}

/**
 * What a row says about its item: its problems now, most serious first, so they stand out. An everyday action says
 * nothing (no "Captured" or "No claims"); an undone one says so, and one still being checked says that. A claim that
 * didn't match and resolved since (true now, fixed, deleted) is history: a quiet "Resolved".
 * Color: amber means "this needs you" (failed, didn't match); red is kept for what destroys data, so it stays rare.
 */
export function rowStatus(item: Action): StatusChip[] {
  if (item.undone && item.result !== 'error') return [{ label: 'Undone', tone: 'mute' }];
  const database = item.app === 'database';
  const problems: (StatusChip | false | undefined)[] = [
    database && item.refs.destructive && { label: 'Deletes data', tone: 'bad' },
    // A key people can read: amber like every problem; red stays for what destroys data.
    postedSecret(item) && { label: 'Posted a secret', tone: 'warn' },
    // A failure Reno is sure of; one the agent redid, or one a later command may have caused, is quiet history.
    failureStands(item) && { label: 'Failed', tone: 'warn' },
    item.result === 'error' && item.redoneBy && { label: 'Done on retry', tone: 'mute' },
    item.result === 'error' && !item.redoneBy && item.resultUnsure && { label: 'Result unclear', tone: 'mute' },
    openClaimAlarm(item) && { label: claimStateLabels[item.claimState!], tone: 'warn', claim: true },
    item.claimState === 'partly' && { label: claimStateLabels.partly, tone: 'warn', claim: true },
    Boolean(item.sentryOutcome?.events) && { label: 'New events', tone: 'warn' },
    repeatStands(item) && { label: `Posted ${timesText(item.repeats!.count)}`, tone: 'warn' },
    Boolean((item.workflowFlag || item.manualFlag) && !item.reviewed) && { label: 'Flagged', tone: 'warn' },
    database && !item.refs.destructive && item.refs.environment === 'production' && { label: 'Production', tone: 'warn' },
    item.result === 'ok' && operationChip(item),
    itemResolved(item) && { label: 'Resolved', tone: 'mute' },
    // One of a loop's later copies: the first one carries the problem.
    Boolean(item.repeatOf) && { label: `Copy ${item.repeatOf!.n}`, tone: 'mute' },
  ];
  const found = problems.filter((chip): chip is StatusChip => Boolean(chip));
  if (found.length) return found;
  return item.claimNote === claimNotes.checking || item.claimState === 'checking' ? [{ label: claimStateLabels.checking, tone: 'info' }] : [];
}

type ClaimForPreview = {
  id: string; quote: string; meaning: string; state: ClaimState; checks: Pick<ClaimCheck, 'name' | 'args' | 'state' | 'note' | 'evidence'>[];
};
const severity: Partial<Record<ClaimState, number>> = { false: 0, broke_later: 0, partly: 1, cant_tell: 2 };

/** The statements that didn't hold and why, for the hover on a row's claim chip: "#142 is open, not merged." */
export function claimEvidence(claims: ClaimForPreview[], limit = 2) {
  return claims.filter(({ state }) => severity[state] !== undefined)
    .sort((a, b) => severity[a.state]! - severity[b.state]!)
    .slice(0, limit)
    .map((claim) => {
      const failing = claim.checks.filter(({ state }) => state === 'fails');
      const reasons = failing.slice(0, 2).map((check) => {
        const latest = check.evidence.at(-1);
        return check.note ?? (latest ? `${latest.label}: ${latest.value}` : `${checkLabel(check)}: doesn’t hold`);
      });
      return { id: claim.id, quote: claim.quote, reasons: reasons.length ? reasons : [claim.meaning] };
    });
}

const slackId = /^[CDGUW][A-Z0-9]{7,}$/;
const shellTool = /^(?:bash|powershell)$/i;
/** A pull request opened or edited: its text is what the agent wrote, like a comment's, even from `gh` in the shell. */
const pullRequestText = /^(?:pr_open|pr_edit|create_pull_request|update_pull_request)$/;

/** Links said the way people say them: acme/web#24, ENG-12. Other links stay as they are. */
const readableLinks = (text: string) => text
  .replace(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/(\d+)[^\s)]*/g, '$1#$2')
  .replace(/https:\/\/linear\.app\/[^/\s]+\/issue\/([a-z][a-z0-9]*-\d+)[^\s)]*/gi, (_, key: string) => key.toUpperCase());

type Previewed = Pick<Action, 'app' | 'type' | 'tool' | 'content' | 'error' | 'result' | 'destination' | 'slackNames' | 'refs'>;
/** The call's error, for an item that didn't go through: one GitHub showed done keeps it only in its record. */
const failure = (item: Previewed) => item.result === 'ok' ? undefined : item.error;

/** Where an item is, by name: the Slack channel or person, or a destination that isn't a raw ID. Never a raw ID. */
function placeByName(item: Previewed) {
  if (item.app === 'slack') {
    if (item.slackNames?.channel) return item.slackNames.channel;
    if (item.destination && !slackId.test(item.destination)) return item.destination;
    return (item.refs.channel ?? item.destination)?.startsWith('D') ? 'Direct message' : undefined;
  }
  return item.destination && !slackId.test(item.destination) ? item.destination : undefined;
}

/**
 * What a row or a timeline step previews: what the agent wrote, with links said by name; else its error; else where it
 * was. Never a raw Slack ID, and never a raw command (a push or a delete run in the shell shows where, not the command).
 */
export function previewOf(item: Previewed) {
  return written(item) || failure(item) || placeByName(item);
}

function written(item: Previewed) {
  const operation = commentOperation(item);
  const command = shellTool.test(item.tool) && operation !== 'post' && operation !== 'edit' && !(item.app === 'github' && pullRequestText.test(item.type));
  const text = !command && item.content && plainPreview(item.app === 'slack' ? slackToMarkdown(item.content, item.slackNames?.people) : item.content);
  return text ? readableLinks(text) : undefined;
}

/** A row's second line: like `previewOf`, but when the title already says where (#27), the repository instead of "PR #27". */
export function rowPreview(item: Previewed) {
  return written(item) || failure(item) || (rowPlace(item) && item.refs.repo) || placeByName(item);
}

/** Where an action happened, said short for its row: #24, ENG-12, a Slack channel or person. */
function rowPlace(item: Previewed) {
  if (item.app === 'github') {
    const number = item.refs.pr ?? Number(item.refs.issue?.match(/#?(\d+)$/)?.[1]);
    return number ? `#${number}` : undefined;
  }
  if (item.app === 'linear') return item.refs.issue?.toUpperCase();
  if (item.app === 'slack') return placeByName(item);
}

/** A row's title: what was done, and where when the title doesn't already say it ("Commented on a pull request · #24"). */
export function rowTitle(item: Previewed & Pick<Action, 'title'>) {
  const title = displayTitle(item);
  const place = rowPlace(item);
  return place && !title.includes(place) ? `${title} · ${place}` : title;
}
