import { Link } from 'react-router';
import {
  ActivitySection, ActivitySourceLink, Button, Chip, Disclosure, DisclosureContent, DisclosureTrigger, FormError, Icon,
} from '@reno/ui';
import { checkLabel, unavailableText, type Action } from '@reno/core';
import type { Id } from '@/lib/convex';
import { dateOf, timeOf } from '@/lib/format';
import { useClaims } from '../hooks/use-claims';
import { checkIcon, checkStateLabel, claimIcon, claimLabel, claimTone } from '../lib/claims';

type Claims = NonNullable<ReturnType<typeof useClaims>['claims']>;
type Claim = Claims[number];
type ClaimsState = ReturnType<typeof useClaims>;

const checkedAt = (at: number) => `${dateOf(at)}, ${timeOf(at)}`;

function Evidence({ claim, state }: { claim: Claim; state: ClaimsState }) {
  return <div className="grid gap-3 border-t border-line px-3 py-3 text-sm">
    <p className="text-ink-2">{claim.meaning}</p>
    <ul className="grid gap-2" aria-label="Evidence">
      {claim.checks.map((check, index) => {
        const detail = check.state === 'unavailable' ? unavailableText(check) : check.note;
        const latest = check.evidence.at(-1);
        return <li key={index} className="flex items-start gap-2">
          <span className="mt-0.5 shrink-0" aria-hidden><Icon name={checkIcon[check.state]} size={14}/></span>
          <div className="grid min-w-0 gap-0.5">
            <span><span className="sr-only">{checkStateLabel[check.state]}: </span>{checkLabel(check)}</span>
            {latest && <span className="text-ink-3">{latest.value} · checked {checkedAt(latest.at)}</span>}
            {detail && detail !== latest?.value && <span className="text-ink-3">{detail}</span>}
            {check.unavailable === 'not_connected' && <Link className="text-brand underline" to={state.connectHref}>Connect it in Integrations</Link>}
          </div>
          {latest?.url && <span className="ml-auto shrink-0"><ActivitySourceLink compact href={latest.url} label={`Open evidence for ${checkLabel(check)}`}/></span>}
        </li>;
      })}
      {!claim.checks.length && <li className="text-ink-3">Reno read this, but it isn’t something Reno can verify.</li>}
    </ul>
    {!claim.closed && <p className="text-ink-3">Reno is still checking. This updates on its own.</p>}
    {claim.correction && <div className="grid gap-2 rounded-(--radius-frame) bg-panel-2 p-3">
      <span className="text-ink-3">Suggested correction</span>
      <p>{claim.correction}</p>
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

function ClaimRow({ claim, state }: { claim: Claim; state: ClaimsState }) {
  return <Disclosure className="rounded-(--radius-frame) border border-line bg-panel">
    <DisclosureTrigger asChild>
      <Button variant="ghost" className="group h-auto w-full items-start justify-start gap-2 whitespace-normal px-3 py-2 text-left font-normal">
        <Chip tone={claimTone[claim.state]} icon={claimIcon[claim.state]}>{claimLabel(claim.state)}</Chip>
        <span className="min-w-0 flex-1 break-words">“{claim.quote}”</span>
        <span className="mt-0.5 shrink-0 text-ink-3 transition-transform group-data-[state=open]:rotate-180" aria-hidden><Icon name="down" size={14}/></span>
        <span className="sr-only">Show evidence</span>
      </Button>
    </DisclosureTrigger>
    <DisclosureContent><Evidence claim={claim} state={state}/></DisclosureContent>
  </Disclosure>;
}

export function ClaimsSection({ item, workspaceId }: { item: Action; workspaceId?: Id<'workspaces'> }) {
  const state = useClaims(item, workspaceId);
  if (!state.visible) return null;
  return <ActivitySection title="Claims" detail={state.summary}>
    {state.status === 'none' && <div className="flex flex-wrap items-center gap-2">
      <Chip tone="mute" icon="check">No claims</Chip>
      <span className="text-ink-3">Nothing in this message states a fact Reno can check, such as a merge, CI result or issue status.</span>
    </div>}
    {state.status === 'checking' && <Chip tone="mute" icon="clock">Checking claims…</Chip>}
    {state.status === 'failed' && <p className="text-ink-3">{state.note}</p>}
    {state.loading && <p className="text-ink-3">Loading claims…</p>}
    {state.claims && <div className="grid gap-2">{state.claims.map((claim) => <ClaimRow key={claim.id} claim={claim} state={state}/>)}</div>}
    {state.offer && <div className="mt-2 flex flex-wrap items-center gap-2">
      <Button size="sm" onClick={state.check}><Icon name="refresh" size={13}/>{state.offer.label}</Button>
      <span className="text-ink-3">{state.offer.why}</span>
    </div>}
  </ActivitySection>;
}
