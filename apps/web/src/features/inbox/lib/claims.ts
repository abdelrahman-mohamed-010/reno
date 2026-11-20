import { claimStateLabels, type CheckState, type ClaimState } from '@reno/core';
import type { IconName, Tone } from '@reno/ui';
import type { FunctionReturnType } from 'convex/server';
import type { api } from '@/lib/convex';

export type ActionClaims = FunctionReturnType<typeof api.claims.review.forAction>;

// As in the reference design: in progress is blue, not fully verified is yellow, wrong is red.
export const claimTone: Record<ClaimState, Tone> = {
  true: 'ok', partly: 'warn', checking: 'info', cant_tell: 'warn', false: 'bad', broke_later: 'bad',
};
export const checkIcon: Record<CheckState, IconName> = { holds: 'good', fails: 'bad', pending: 'clock', unavailable: 'help' };
export const checkStateLabel: Record<CheckState, string> = { holds: 'Holds', fails: 'Doesn’t hold', pending: 'Checking', unavailable: 'Not checked' };
export const claimLabel = (state: ClaimState) => claimStateLabels[state];

/** "3 of 4 verified", or an honest count of what couldn't be checked, including statements Reno has no way to check. */
export function claimSummary(states: ClaimState[], unchecked = 0) {
  if (!states.length) return undefined;
  const verified = states.filter((state) => state === 'true').length;
  const partly = states.filter((state) => state === 'partly').length;
  const wrong = states.filter((state) => state === 'false' || state === 'broke_later').length;
  const unknown = states.filter((state) => state === 'cant_tell').length;
  const parts = [`${verified} of ${states.length} verified`];
  if (partly) parts.push(`${partly} partly`);
  if (wrong) parts.push(`${wrong} not holding`);
  if (unknown) parts.push(`${unknown} can’t tell`);
  if (unchecked) parts.push(`${unchecked} not checked`);
  return parts.join(' · ');
}
