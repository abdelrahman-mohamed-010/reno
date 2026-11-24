import { checkLabel, claimAlarm, claimNotes, claimStateLabels, plainPreview, slackToMarkdown, type Action, type ClaimCheck, type ClaimState } from '@reno/core';
import type { Tone } from '@reno/ui';

export type StatusChip = { label: string; tone: Tone; claim?: boolean };

/**
 * What a row says about its item: its problems, most serious first, so they stand out. An everyday action says
 * nothing (no "Captured" or "No claims"); an undone one says so, and one still being checked says that.
 */
export function rowStatus(item: Action): StatusChip[] {
  if (item.undone && item.result !== 'error') return [{ label: 'Undone', tone: 'mute' }];
  const database = item.app === 'database';
  const problems: (StatusChip | false | undefined)[] = [
    item.result === 'error' && { label: 'Failed', tone: 'bad' },
    claimAlarm(item.claimState) && { label: claimStateLabels[item.claimState!], tone: 'bad', claim: true },
    database && item.refs.destructive && { label: 'Destructive', tone: 'bad' },
    item.claimState === 'partly' && { label: claimStateLabels.partly, tone: 'warn', claim: true },
    Boolean(item.sentryOutcome?.events) && { label: 'New events', tone: 'warn' },
    Boolean(item.workflowFlag && !item.reviewed) && { label: 'Flagged', tone: 'warn' },
    database && !item.refs.destructive && item.refs.environment === 'production' && { label: 'Production', tone: 'warn' },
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

/** What a row or a timeline step previews: what the agent wrote, else its error, else where it went. */
export function previewOf(item: Pick<Action, 'app' | 'content' | 'error' | 'destination' | 'slackNames'>) {
  const text = item.content && plainPreview(item.app === 'slack' ? slackToMarkdown(item.content, item.slackNames?.people) : item.content);
  return text || item.error || item.destination;
}
