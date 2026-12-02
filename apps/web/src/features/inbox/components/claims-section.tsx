import { Link } from 'react-router';
import {
  ActivitySection, ActivitySourceLink, Button, Callout, Chip, ConfirmDialog, Disclosure, DisclosureContent, DisclosureTrigger, Icon,
  Menu, MenuContent, MenuItem, MenuPortal, MenuTrigger,
} from '@reno/ui';
import { checkLabel, claimAlarm, unavailableText } from '@reno/core';
import { dateOf, timeOf } from '@/lib/format';
import type { useClaims } from '../hooks/use-claims';
import { checkColor, checkIcon, checkStateLabel, claimLabel, claimLine, claimTone, feedbackReasons, type ActionClaims } from '../lib/claims';
import { CapabilityReason } from './capability-reason';
import { needsActionId } from './needs-you';
import { ClaimsSkeleton } from './skeletons';

type Claim = ActionClaims[number];
type ClaimsState = ReturnType<typeof useClaims>;

const checkedAt = (at: number) => `${dateOf(at)}, ${timeOf(at)}`;
const laterLabel = 'Later: ';

/** Takes the reader to "What needs you", whose button posts this correction: one button per problem. */
function toNeedsAction() {
  const button = document.getElementById(needsActionId);
  button?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  button?.focus({ preventScroll: true });
}

/**
 * The correction for a statement that didn't match: copy it, or post it after a confirm; else why it can't be posted.
 * When "What needs you" already has the Post button for it (`posts`), this points there instead of a second button.
 */
function Correction({ claim, state, posts }: { claim: Claim; state: ClaimsState; posts: boolean }) {
  const { can, ready, fixHref } = state.correction(claim);
  return <div className="grid gap-2">
    <div className="grid min-w-0 gap-0.5">
      <span className="text-[length:var(--text-xs)] font-semibold text-ink-3">Suggested correction</span><p className="wrap-anywhere">{claim.correction}</p>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" onClick={() => state.copy(claim.id, claim.correction!)}>
        <Icon name="copy" size={13}/>{state.copied === claim.id ? 'Copied' : 'Copy'}
      </Button>
      {claim.posted
        ? <span className="text-ink-3">Posted {checkedAt(claim.posted.at)}{claim.posted.url && <> · <a className="underline" href={claim.posted.url} target="_blank" rel="noreferrer">Open</a></>}</span>
        : ready && posts ? <Button size="sm" variant="ghost" className="text-ink-3" onClick={toNeedsAction}>Post it from What needs you<Icon name="up" size={13}/></Button>
          : ready ? <Button size="sm" onClick={() => state.askToPost(claim.id)}><Icon name="send" size={13}/>Post…</Button>
          : can.status !== 'none' && can.reason && <span className="min-w-0 text-ink-3"><CapabilityReason can={can} fixHref={fixHref}/></span>}
    </div>
  </div>;
}

/** "Was Reno right?" on a statement that didn't match: the answers measure how often a mismatch is right. */
function Feedback({ claim, state }: { claim: Claim; state: ClaimsState }) {
  const answer = state.answer(claim.id);
  const canceled = state.canceledFor(claim.id);
  const busy = state.rating === claim.id;
  // Asked quietly, in smaller and lighter text: it helps Reno, it isn't what the reader came for.
  const quiet = 'text-[length:var(--text-xs)] text-ink-3';
  return <div className={`flex flex-wrap items-center gap-x-1 gap-y-1 ${quiet}`}>
    <span role="status">{answer ? `You said Reno was ${answer.right ? 'right' : `wrong${answer.reason ? `: ${answer.reason.toLowerCase()}` : ''}`}.` : 'Was Reno right?'}</span>
    <Button size="sm" variant="ghost" className={quiet} aria-pressed={answer?.right === true} disabled={busy} onClick={() => state.rate(claim.id, true)}>
      Reno was right
    </Button>
    <Menu modal={false}>
      <MenuTrigger asChild>
        <Button size="sm" variant="ghost" className={quiet} aria-pressed={answer?.right === false} disabled={busy}>Reno was wrong<Icon name="down" size={11}/></Button>
      </MenuTrigger>
      <MenuPortal><MenuContent align="start" sideOffset={4} className="uiSelectContent min-w-44">
        {feedbackReasons.map(({ value, label }) => <MenuItem key={value} className="uiSelectItem" onSelect={() => state.rate(claim.id, false, value)}>{label}</MenuItem>)}
      </MenuContent></MenuPortal>
    </Menu>
    {!!canceled.length && <span className="basis-full" role="status">Canceled what was waiting to run: {canceled.join(', ')}.</span>}
  </div>;
}

/** "#24 is open." and "#24 is open" say the same thing: the note is shown only when it adds something. */
const sameWords = (a: string, b?: string) => b !== undefined && a.replace(/\.$/, '') === b.replace(/\.$/, '');

function Evidence({ claim, state, posts }: { claim: Claim; state: ClaimsState; posts: boolean }) {
  const line = claimLine(claim);
  // Under its statement, beside a thin rule like the session timeline's: no panel of its own. Each check is one line,
  // like a CI check: its mark, what Reno found, and where and when, then why when that adds something.
  return <div className="mt-1 mb-4 ml-[7px] grid gap-4 border-l border-line pl-[17px] text-sm">
    {line && <p className="text-ink-2">{line}</p>}
    {claim.checks.length === 0 && <p className="text-ink-2">{claim.meaning}</p>}
    <ul className="grid gap-3" aria-label="Evidence">
      {claim.checks.map((check, index) => {
        const detail = check.state === 'unavailable' ? unavailableText(check) : check.note;
        const latest = check.evidence.filter(({ label }) => !label.startsWith(laterLabel)).at(-1);
        const later = check.later?.heldAt ? check.evidence.find(({ label }) => label.startsWith(laterLabel)) : undefined;
        return <li key={index} className="grid grid-cols-[14px_minmax(0,1fr)_auto] items-start gap-x-2.5">
          <span className={`mt-[3px] ${checkColor[check.state]}`} aria-hidden><Icon name={checkIcon[check.state]} size={14}/></span>
          <div className="grid min-w-0 gap-1 wrap-anywhere">
            <p><span className="sr-only">{checkStateLabel[check.state]} · {checkLabel(check)}: </span>
              <span className="font-medium text-ink">{latest ? latest.value : checkLabel(check)}</span>
              {latest && <span className="text-ink-3"> · {latest.label}, checked {checkedAt(latest.at)}</span>}
            </p>
            {detail && detail !== line && !sameWords(detail, latest?.value) && <span className="text-ink-2">{detail}</span>}
            {later && <span className="text-ink-2">Later: {later.value}, seen {checkedAt(check.later!.heldAt!)}</span>}
            {check.unavailable === 'not_connected' && <Link className="inlineLink" to={state.connectHref}>Connect it in Integrations</Link>}
          </div>
          {latest?.url ? <ActivitySourceLink href={latest.url} label={`Open evidence for ${checkLabel(check)}`}/> : <span/>}
        </li>;
      })}
      {!claim.checks.length && <li className="text-ink-3">Reno read this, but it isn’t something Reno can check.</li>}
    </ul>
    {(claim.offered || claim.posted) && claim.correction && <Correction claim={claim} state={state} posts={posts}/>}
    {claimAlarm(claim.state) && <Feedback claim={claim} state={state}/>}
  </div>;
}

function ClaimRow({ claim, state, defaultOpen, posts }: { claim: Claim; state: ClaimsState; defaultOpen: boolean; posts: boolean }) {
  const resolved = claimAlarm(claim.state) && Boolean(claim.resolved);
  // One line per statement: its result and its words. Why, and the evidence, open below. No frame or dividers: rows
  // like the session timeline's, lined up with the section's text.
  return <Disclosure defaultOpen={defaultOpen}>
    <DisclosureTrigger asChild>
      <Button variant="ghost" className="group -mx-2 grid h-auto w-[calc(100%+16px)] grid-cols-[max-content_minmax(0,1fr)_14px] items-start justify-start gap-2 whitespace-normal px-2 py-1.5 text-left font-normal">
        <Chip tone={resolved ? 'mute' : claimTone[claim.state]}>{resolved ? 'Resolved' : claimLabel(claim.state)}</Chip>
        <span className="min-w-0 break-words font-medium text-ink">“{claim.quote}”</span>
        <span className="mt-0.5 shrink-0 text-ink-3 transition-transform group-data-[state=open]:rotate-180" aria-hidden><Icon name="down" size={14}/></span>
        <span className="sr-only">Show evidence</span>
      </Button>
    </DisclosureTrigger>
    <DisclosureContent><Evidence claim={claim} state={state} posts={posts}/></DisclosureContent>
  </Disclosure>;
}

/** Posting a correction always asks first: where it goes, as whom, and the exact text. A refusal is news, shown here. */
export function CorrectionConfirm({ state }: { state: ClaimsState }) {
  const confirm = state.confirm;
  if (!confirm) return null;
  return <ConfirmDialog open onOpenChange={(open) => { if (!open) state.closeConfirm(); }} title="Post this correction?" description={confirm.description}
    confirm={confirm.refused ? undefined : confirm.posting ? 'Posting…' : confirm.confirm} busy={confirm.posting} onConfirm={state.postCorrection}>
    <blockquote className="confirmQuote">{confirm.claim.correction}</blockquote>
    <span className="text-[length:var(--text-sm)] text-ink-3">Right before posting, Reno checks again. If it’s true by then, nothing is posted.</span>
    {confirm.refused && <Callout tone="info" size="sm" role="status">{confirm.refused}</Callout>}
    {confirm.error && <Callout tone="bad" size="sm" role="alert">{confirm.error}</Callout>}
  </ConfirmDialog>;
}

/**
 * What the message said about pull requests, tickets and errors, checked against them: a narrow, supporting check.
 * `posted`: the statement whose correction "What needs you" posts, so its own card doesn't repeat the button.
 */
export function ClaimsSection({ state, posted }: { state: ClaimsState; posted?: string }) {
  // A message with nothing in it to check needs no section: the list says nothing about it either.
  if (!state.visible || state.status === 'none') return null;
  const firstOpen = state.claims?.find((claim) => claimAlarm(claim.state) && !claim.resolved)?.id;
  return <ActivitySection title="What it said about PRs and tickets" detail={state.summary}>
    {state.status === 'checking' && <div className="flex flex-wrap items-center gap-2">
      <Chip tone="info">Checking…</Chip>{state.retry && <span className="text-ink-3" role="status">{state.retry}</span>}
    </div>}
    {state.status === 'failed' && <p className="text-ink-3">{state.note}</p>}
    {state.loading && <ClaimsSkeleton/>}
    {!!state.claims?.length && <div className="grid gap-1">
      {state.claims.map((claim) => <ClaimRow key={claim.id} claim={claim} state={state} defaultOpen={claim.id === firstOpen} posts={claim.id === posted}/>)}
    </div>}
    {!!state.unchecked.length && <Disclosure className="mt-2">
      <DisclosureTrigger asChild>
        <Button variant="ghost" size="sm" className="group h-auto justify-start whitespace-normal px-0 text-left font-normal text-ink-3">
          <span className="shrink-0 transition-transform group-data-[state=open]:rotate-90" aria-hidden><Icon name="right" size={13}/></span>
          Not checked: {state.unchecked.length === 1 ? '1 statement' : `${state.unchecked.length} statements`} Reno has no way to check
        </Button>
      </DisclosureTrigger>
      <DisclosureContent>
        <ul className="grid gap-1 pt-1 pl-5 text-sm text-ink-3">
          {state.unchecked.map((claim) => <li key={claim.id} className="wrap-anywhere">“{claim.quote}”</li>)}
        </ul>
      </DisclosureContent>
    </Disclosure>}
    {state.offer && <div className="mt-2 flex flex-wrap items-center gap-2">
      <Button size="sm" onClick={state.check}><Icon name="refresh" size={13}/>{state.offer.label}</Button>
      <span className="text-ink-3">{state.offer.why}</span>
    </div>}
  </ActivitySection>;
}
