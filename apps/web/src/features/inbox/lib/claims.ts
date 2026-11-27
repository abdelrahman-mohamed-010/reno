import { claimAlarm, claimStateLabels, providerNames, unavailableText, type CheckState, type ClaimState, type ResolvedReason } from '@reno/core';
import type { IconName, Tone } from '@reno/ui';
import type { FunctionReturnType } from 'convex/server';
import type { api } from '@/lib/convex';
import { timeOf } from '@/lib/format';

export type ActionClaims = FunctionReturnType<typeof api.claims.review.forAction>;
export type EarlierClaims = FunctionReturnType<typeof api.claims.review.earlier>;
type Claim = ActionClaims[number];

// Neutral words: matching or not matching what GitHub, Linear or Sentry say, never an accusation. In progress is blue,
// not fully matching is yellow, an open mismatch is red; a resolved one is quiet history.
export const claimTone: Record<ClaimState, Tone> = {
  // Amber for what needs a look; "can't tell" is no alarm, so it stays quiet. Green only for what matched.
  true: 'ok', partly: 'warn', checking: 'info', cant_tell: 'mute', false: 'warn', broke_later: 'warn',
};
// Each check's mark, like a CI check: a plain tick or cross in its color, a dash for what Reno couldn't check.
export const checkIcon: Record<CheckState, IconName> = { holds: 'check', fails: 'x', pending: 'clock', unavailable: 'minus' };
export const checkColor: Record<CheckState, string> = { holds: 'text-ok', fails: 'text-warn', pending: 'text-ink-3', unavailable: 'text-ink-3' };
export const checkStateLabel: Record<CheckState, string> = { holds: 'Matches', fails: 'Doesn’t match', pending: 'Checking', unavailable: 'Not checked' };
export const claimLabel = (state: ClaimState) => claimStateLabels[state];

/** Why Reno was wrong, as you tell it: the reasons `claims.feedback.rate` takes. */
export const feedbackReasons = [
  { value: 'too_late', label: 'Checked too late' },
  { value: 'wrong_subject', label: 'Wrong PR or ticket' },
  { value: 'not_a_claim', label: 'Not a claim' },
  { value: 'was_true', label: 'It was true' },
] as const;
export type FeedbackReason = typeof feedbackReasons[number]['value'];
export const feedbackLabel = (reason?: string) => feedbackReasons.find(({ value }) => value === reason)?.label;

/**
 * "2 checked: 1 matches, 1 didn’t match · 1 not checked". A mismatch that resolved since is counted as such, and
 * statements Reno has no way to check are counted apart.
 */
export function claimSummary(claims: Pick<Claim, 'state' | 'resolved'>[], unchecked = 0) {
  if (!claims.length) return undefined;
  const count = (test: (claim: Pick<Claim, 'state' | 'resolved'>) => boolean) => claims.filter(test).length;
  const parts = [
    [count(({ state }) => state === 'true'), 'matches'],
    [count(({ state }) => state === 'partly'), 'partly matches'],
    [count(({ state, resolved }) => state === 'false' && !resolved), 'didn’t match'],
    [count(({ state, resolved }) => state === 'broke_later' && !resolved), 'no longer holds'],
    [count(({ state, resolved }) => claimAlarm(state) && Boolean(resolved)), 'resolved'],
    [count(({ state }) => state === 'cant_tell'), 'can’t tell'],
    [count(({ state }) => state === 'checking'), 'checking'],
  ] as const;
  const shown = parts.filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`);
  return `${claims.length} checked: ${shown.join(', ')}${unchecked ? ` · ${unchecked} not checked` : ''}`;
}

type ResolvedView = { reason: ResolvedReason; at: number; since?: number; by?: 'someone' };

/** Why a statement that didn't match needs nothing now: "True since 3:15 PM", "Fixed in an edit at 3:20 PM". */
export function resolvedLabel(resolved: ResolvedView, clock: (at: number) => string = timeOf) {
  const when = clock(resolved.since ?? resolved.at);
  switch (resolved.reason) {
    case 'true_now': return `True since ${when}`;
    case 'holding_again': return `Holds again since ${when}`;
    case 'fixed_in_edit': return resolved.by === 'someone' ? `Edited at ${when}, and no longer says this` : `Fixed in an edit at ${when}`;
    case 'message_gone': return resolved.by === 'someone' ? `The message was deleted (seen at ${when})` : `The message was deleted at ${when}`;
    case 'marked_wrong': return 'You marked Reno’s result wrong';
  }
}

/** The providers a statement's checks read, by name: "GitHub", "GitHub and Linear". */
function checkedWith(claim: Pick<Claim, 'checks'>) {
  const names = new Set(claim.checks.filter(({ state }) => state === 'holds' || state === 'fails').map(({ name, args }) =>
    name === 'sentry.quiet' ? providerNames.sentry
      : (name === 'issue.done' || name === 'issue.state') && !/^[\w.-]+\/[\w.-]+#\d+$/.test(args.issue ?? '') ? providerNames.linear : providerNames.github));
  return [...names].join(' and ');
}

/**
 * What a statement's verdict means, after its chip: "when sent (3:01 PM)", "Didn’t match when sent (2:52 PM). True since
 * 3:15 PM.", "Matches GitHub.", or why Reno can't tell.
 */
export function claimLine(claim: Pick<Claim, 'state' | 'at' | 'checks' | 'resolved' | 'closed'>, clock: (at: number) => string = timeOf) {
  const sent = clock(claim.at);
  if (claim.resolved) {
    const said = claim.state === 'broke_later' ? `Matched when sent (${sent}), then stopped holding.` : `Didn’t match when sent (${sent}).`;
    return `${said} ${resolvedLabel(claim.resolved, clock)}.`;
  }
  switch (claim.state) {
    case 'false': return `Didn’t match when it was sent (${sent}).`;
    case 'broke_later': return `Matched when it was sent (${sent}), and doesn’t hold now.`;
    case 'true': { const names = checkedWith(claim); return names ? `Matches ${names}.` : undefined; }
    case 'partly': {
      const held = claim.checks.filter(({ state }) => state === 'holds').length;
      return `${held} of ${claim.checks.length} checks matched.`;
    }
    case 'checking': return 'Reno is still checking. This updates on its own.';
    case 'cant_tell': {
      const check = claim.checks.find(({ state }) => state === 'unavailable');
      return check ? unavailableText(check) : undefined;
    }
  }
}
