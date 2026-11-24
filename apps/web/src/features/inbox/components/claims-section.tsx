import { Link } from 'react-router';
import {
  ActivitySection, ActivitySourceLink, Button, Chip, Disclosure, DisclosureContent, DisclosureTrigger, FormError, Icon,
} from '@reno/ui';
import { checkLabel, claimAlarm, unavailableText, type Action } from '@reno/core';
import type { Id } from '@/lib/convex';
import { dateOf, timeOf } from '@/lib/format';
import { useClaims } from '../hooks/use-claims';
import { checkIcon, checkStateLabel, claimLabel, claimTone, type ActionClaims } from '../lib/claims';
import { ClaimsSkeleton } from './skeletons';

type Claim = ActionClaims[number];
type ClaimsState = ReturnType<typeof useClaims>;

const checkedAt = (at: number) => `${dateOf(at)}, ${timeOf(at)}`;
const laterLabel = 'Later: ';

function Evidence({ claim, state }: { claim: Claim; state: ClaimsState }) {
  return <div className="grid gap-3 border-t border-line-2 px-3 py-3 text-sm">
    {claim.checks.length === 0 && <p className="text-ink-2">{claim.meaning}</p>}
    <ul className="grid gap-2" aria-label="Evidence">
      {claim.checks.map((check, index) => {
        const detail = check.state === 'unavailable' ? unavailableText(check) : check.note;
        const latest = check.evidence.filter(({ label }) => !label.startsWith(laterLabel)).at(-1);
        const later = check.later?.heldAt ? check.evidence.find(({ label }) => label.startsWith(laterLabel)) : undefined;
        return <li key={index} className="flex items-start gap-2">
          <span className="mt-0.5 shrink-0" aria-hidden><Icon name={checkIcon[check.state]} size={14}/></span>
          <div className="grid min-w-0 gap-0.5 wrap-anywhere">
            {!latest && <span className="font-medium"><span className="sr-only">{checkStateLabel[check.state]}: </span>{checkLabel(check)}</span>}
            {latest && <><strong className="text-[length:var(--text-xl)] font-semibold">{latest.value}</strong>
              <span className="text-ink-3">{latest.label} · checked {checkedAt(latest.at)}</span>
              <span className={claim.checks.length > 1 ? 'text-ink-2' : 'sr-only'}>{checkStateLabel[check.state]} · {checkLabel(check)}</span></>}
            {detail && detail !== latest?.value && <span className="text-ink-3">{detail}</span>}            {later && <span className="text-ink-2">Became true later: {later.value}, {checkedAt(check.later!.heldAt!)}</span>}
            {check.unavailable === 'not_connected' && <Link className="text-brand underline" to={state.connectHref}>Connect it in Integrations</Link>}
          </div>
          {latest?.url && <span className="ml-auto shrink-0"><ActivitySourceLink compact href={latest.url} label={`Open evidence for ${checkLabel(check)}`}/></span>}
        </li>;
      })}
      {!claim.checks.length && <li className="text-ink-3">Reno read this, but it isn’t something Reno can verify.</li>}
    </ul>
    {!claim.closed && <p className="text-ink-3">Reno is still checking. This updates on its own.</p>}
    {claim.correction && <div className="flex flex-wrap items-center justify-between gap-2 rounded-(--radius-card) bg-panel-2 p-3">
      <div className="grid min-w-0 gap-0.5"><strong className="text-ink-2">Suggested correction</strong><p className="wrap-anywhere">{claim.correction}</p></div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => state.copy(claim.id, claim.correction!)}>
          <Icon name="copy" size={13}/>{state.copied === claim.id ? 'Copied' : 'Copy'}
        </Button>
        {claim.posted
          ? <span className="text-ink-3">Posted {checkedAt(claim.posted.at)}{claim.posted.url && <> · <a className="underline" href={claim.posted.url} target="_blank" rel="noreferrer">Open</a></>}</span>
          : state.canPost && <Button size="sm" variant="primary" disabled={state.posting === claim.id} onClick={() => state.postCorrection(claim.id)}>
            {state.posting === claim.id ? 'Posting…' : state.postTarget}
          </Button>}
      </div>
      {state.failedFor === claim.id && <FormError>{state.postError}</FormError>}
    </div>}
  </div>;
}

function ClaimRow({ claim, state, defaultOpen }: { claim: Claim; state: ClaimsState; defaultOpen: boolean }) {
  return <Disclosure defaultOpen={defaultOpen} className="border-b border-line-2 last:border-b-0">
    <DisclosureTrigger asChild>
      <Button variant="ghost" className="group grid h-auto w-full grid-cols-[max-content_minmax(0,1fr)_14px] items-start justify-start gap-2 whitespace-normal px-3 py-2 text-left font-normal">
        <Chip tone={claimTone[claim.state]}>{claimLabel(claim.state)}</Chip>
        <span className="min-w-0 break-words font-medium text-ink">“{claim.quote}”</span>
        <span className="mt-0.5 shrink-0 text-ink-3 transition-transform group-data-[state=open]:rotate-180" aria-hidden><Icon name="down" size={14}/></span>
        <span className="sr-only">Show evidence</span>
      </Button>
    </DisclosureTrigger>
    <DisclosureContent><Evidence claim={claim} state={state}/></DisclosureContent>
  </Disclosure>;
}

export function ClaimsSection({ item, workspaceId, claims }: { item: Action; workspaceId?: Id<'workspaces'>; claims?: ActionClaims }) {
  const state = useClaims(item, claims, workspaceId);
  if (!state.visible) return null;
  const firstDisputed = state.claims?.find((claim) => claimAlarm(claim.state))?.id;
  return <ActivitySection title="Claim checks" detail={state.summary}>
    {state.status === 'none' && <div className="flex flex-wrap items-center gap-2">
      <Chip tone="mute">No claims</Chip>
      <span className="text-ink-3">Nothing in this message states a fact Reno can check, such as a merge, CI result or issue status.</span>
    </div>}
    {state.status === 'checking' && <div className="flex flex-wrap items-center gap-2">
      <Chip tone="info">Checking claims…</Chip>{state.retry && <span className="text-ink-3" role="status">{state.retry}</span>}
    </div>}
    {state.status === 'failed' && <p className="text-ink-3">{state.note}</p>}
    {state.loading && <ClaimsSkeleton/>}
    {!!state.claims?.length && <div className="overflow-hidden rounded-(--radius-card) border border-line">
      {state.claims.map((claim) => <ClaimRow key={claim.id} claim={claim} state={state} defaultOpen={claim.id === firstDisputed}/>)}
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
