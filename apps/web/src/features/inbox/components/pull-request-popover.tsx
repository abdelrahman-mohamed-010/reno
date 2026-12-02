import {
  Avatar, Button, Hint, Icon, IconButton, Input, Popover, PopoverContent, PopoverPortal, PopoverTrigger, type IconName,
} from '@reno/ui';
import type { PullState, ReviewerRow, usePullRequest } from '../hooks/use-pull-request';

type Pull = ReturnType<typeof usePullRequest>;

const states: Record<PullState, { label: string; icon: IconName }> = {
  open: { label: 'Open', icon: 'pr' },
  draft: { label: 'Draft', icon: 'prDraft' },
  merged: { label: 'Merged', icon: 'merged' },
  closed: { label: 'Closed', icon: 'prClosed' },
};

/** GitHub's marks for a review. */
const reviews: Record<NonNullable<ReviewerRow['review']>, { label: string; icon: IconName }> = {
  approved: { label: 'Approved', icon: 'good' },
  changes: { label: 'Requested changes', icon: 'changes' },
  commented: { label: 'Commented', icon: 'message' },
};

/**
 * The pull request's state, first in the item's toolbar. On an open one it's the button that moves it back to draft
 * (after a confirm); once it's a draft, merged or closed, it shows that, in GitHub's colors.
 */
export function PullStateTool({ pull }: { pull: Pull }) {
  if (!pull.target) return null;
  const number = `#${pull.target.pr}`;
  const state = pull.status?.state;
  if (state && state !== 'open') {
    const label = `${number} is ${state === 'draft' ? 'a draft' : state}`;
    return <Hint label={label}>
      <span className="prStateMark" data-state={state} role="img" aria-label={label}><Icon name={states[state].icon}/></span>
    </Hint>;
  }
  // Until GitHub answers (or when it can't), the same button, off, saying why.
  if (!state) return <IconButton icon="prDraft" label={pull.statusProblem ?? `Reading ${number} from GitHub…`} aria-disabled="true"/>;
  const label = `Move ${number} back to draft`;
  return <Popover open={pull.draft.open} onOpenChange={pull.draft.setOpen}>
    <Hint label={label}>
      <PopoverTrigger asChild><Button variant="ghost" className="uiIconButton" aria-label={label}><Icon name="prDraft"/></Button></PopoverTrigger>
    </Hint>
    <PopoverPortal>
      <PopoverContent align="end" sideOffset={6} collisionPadding={8} className="prConfirmPopover" aria-label={label}>
        <p className="prConfirmTitle">Move {number} back to draft?</p>
        <p className="prConfirmText">No one can merge it until it’s marked ready for review again.</p>
        {pull.draft.problem && <p className="prConfirmProblem" role="alert">{pull.draft.problem}</p>}
        <span className="prConfirmButtons">
          <Button size="sm" variant="ghost" disabled={pull.draft.busy} onClick={() => pull.draft.setOpen(false)}>Cancel</Button>
          <Button size="sm" variant="primary" disabled={pull.draft.busy} onClick={pull.draft.run}>{pull.draft.busy ? 'Moving…' : 'Move to draft'}</Button>
        </span>
      </PopoverContent>
    </PopoverPortal>
  </Popover>;
}

/** A person's picture, or the team mark. */
function Who({ row }: { row: ReviewerRow }) {
  if (row.typed) return <span className="prWhoTeam" aria-hidden="true"><Icon name="userPlus" size={12}/></span>;
  return row.kind === 'team'
    ? <span className="prWhoTeam" aria-hidden="true"><Icon name="users" size={12}/></span>
    : <Avatar name={row.name} src={row.avatarUrl} appearance="account" decorative/>;
}

function ReviewMark({ row }: { row: ReviewerRow }) {
  if (!row.review) return <span className="prReview"/>;
  const mark = reviews[row.review];
  const label = row.asked ? `${mark.label}; asked again` : mark.label;
  return <Hint label={label}>
    <span className="prReview" data-review={row.review} role="img" aria-label={label}><Icon name={mark.icon} size={14}/></span>
  </Hint>;
}

/**
 * A row, like GitHub's reviewer picker: the checkbox says a review is asked for, and clicking the row checks or unchecks
 * it, at once. Someone who already reviewed shows how, and can be asked again.
 */
function Row({ pull, row }: { pull: Pull; row: ReviewerRow }) {
  const body = <>
    <span className="uiCheckbox sm prCheck" data-state={row.asked ? 'checked' : 'unchecked'} aria-hidden="true">{row.asked && <Icon name="check" size={10}/>}</span>
    <Who row={row}/>
    <span className="prName">{row.typed ? `Ask ${row.label}` : row.label}</span>
    <ReviewMark row={row}/>
  </>;
  if (!pull.canAsk) return <li className="prRow"><span className="prToggle">{body}</span></li>;
  return <li className="prRow" data-pending={row.pending || undefined}>
    <Button variant="ghost" className="prToggle" role="checkbox" aria-checked={row.asked} onClick={() => pull.toggle(row)}>{body}</Button>
    <span className="prAgain">
      {!row.asked && row.review && <IconButton icon="refresh" size="sm" label={`Re-request review from ${row.label}`} onClick={() => pull.toggle(row)}/>}
    </span>
  </li>;
}

/** While GitHub answers: rows, empty, so nothing jumps when they fill in. */
function RowsLoading() {
  return <div className="prRowsLoading" aria-busy="true" aria-label="Reading GitHub">
    {['w-1/3', 'w-2/5', 'w-1/4'].map((width) => <span key={width} className="prSkelRow"><span className="prSkelDot"/><span className={`prSkel ${width}`}/></span>)}
  </div>;
}

function Body({ pull }: { pull: Pull }) {
  const { status } = pull;
  const problem = pull.problem ?? pull.statusProblem;
  if (!status) return problem ? <p className="prProblem" role="alert">{problem}</p> : <RowsLoading/>;
  const state = states[status.state];
  return <>
    <header className="prHead">
      <span className="prState" data-state={status.state}><Icon name={state.icon} size={13}/>{state.label}</span>
      <span className="prWhere">{status.repo} #{status.number}</span>
      <a className="prTitle" href={status.url} target="_blank" rel="noreferrer">{status.title}</a>
    </header>

    <section className="prSection" aria-label="Reviewers">
      <h3>Reviewers</h3>
      {pull.searchable && pull.canAsk && <span className="prSearch">
        <Icon name="search" size={13}/>
        <Input type="text" role="searchbox" autoComplete="off" spellCheck={false} className="prSearchInput" aria-label="Find someone to ask"
          placeholder="Find someone, or type a GitHub username" value={pull.query}
          onChange={(event) => pull.setQuery(event.currentTarget.value)} onKeyDown={pull.onSearchKey}/>
      </span>}
      {pull.loading
        ? <RowsLoading/>
        : pull.rows.length
          ? <ul className="prList">{pull.rows.map((row) => <Row key={row.key} pull={pull} row={row}/>)}</ul>
          : !pull.problem && <p className="prNone">{pull.query.trim() ? 'No one here matches. Type their whole GitHub username.' : 'No one else can review it yet.'}</p>}
    </section>

    {!pull.canAsk && <p className="prNote">#{status.number} is {status.state}, so its reviewers can’t change.</p>}
    {pull.problem && <p className="prProblem" role="alert">{pull.problem}</p>}
  </>;
}

/** Reviewers, in the toolbar of an item that is a GitHub pull request: a small popover that reads GitHub. */
export function ReviewersTool({ pull }: { pull: Pull }) {
  if (!pull.target) return null;
  const label = `Reviewers on #${pull.target.pr}`;
  return <Popover open={pull.open} onOpenChange={pull.setOpen}>
    <Hint label={label}>
      <PopoverTrigger asChild>
        <Button variant="ghost" className="uiIconButton" aria-label={label}><Icon name="userPlus"/></Button>
      </PopoverTrigger>
    </Hint>
    <PopoverPortal>
      <PopoverContent align="end" sideOffset={6} collisionPadding={8} className="prPopover" aria-label={label}
        onOpenAutoFocus={(event) => event.preventDefault()}>
        <Body pull={pull}/>
      </PopoverContent>
    </PopoverPortal>
  </Popover>;
}
