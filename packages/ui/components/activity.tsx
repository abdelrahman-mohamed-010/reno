import { forwardRef, type ComponentPropsWithoutRef, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { Popover, Slot } from 'radix-ui';
import { Avatar } from '../primitives/avatar';
import { Button, Hint, IconButton } from '../primitives/button';
import { Icon, Logo, type IconName } from '../primitives/icon';
import { RichText } from './markdown';

type ActivityTime = { text: string; dateTime: string };
type ActivitySource = { href: string; label: string };

/** An icon that opens the source in a new tab, named by its tooltip. */
export function ActivitySourceLink({ href, label }: ActivitySource) {
  return <Hint label={label}><Button asChild size="md" variant="ghost" className="openIcon">
    <a href={href} target="_blank" rel="noreferrer" aria-label={label}><Icon name="external" size={14}/></a>
  </Button></Hint>;
}

export function IdentityTag({ label, initial, hint, asChild, children }: {
  label: string; initial: string;
  /** The tooltip: the full name by default, or what the link does. */
  hint?: ReactNode;
  asChild?: boolean; children?: ReactNode;
}) {
  const Tag = asChild ? Slot.Root : 'span';
  // The whole name shows when there's room; only a row too narrow for it shortens it, with the full name in the tooltip.
  return <Hint label={hint ?? label}>
    <Tag className="sessionTag">
      <Avatar name={label} appearance="session" decorative fallback={initial}/>
      <Slot.Slottable>{asChild ? children : <span className="sessionLabel">{label}</span>}</Slot.Slottable>
    </Tag>
  </Hint>;
}

export function ActivityDetail({ title, current, pagination, toolbar, onBack, children }: {
  title: string;
  current?: { service: string; title: string };
  pagination?: { index: number; total: number; onMove: (amount: number) => void };
  toolbar?: ReactNode;
  onBack: () => void;
  children: ReactNode;
}) {
  return <section className="detail" aria-label="Review detail">
    <header className="detailBar">
      <IconButton className="mobileOnly" icon="arrowLeft" label="Back to inbox" onClick={onBack}/>
      <div className="breadcrumbs">
        <span>{title}</span>
        {/* The app's logo shows here, once: the title under it is plain text, lined up with the line below it. */}
        {current && <><span className="crumbDivider">/</span><Logo name={current.service} size={13}/><strong>{current.title}</strong></>}
      </div>
      <div className="ml-auto flex shrink-0 items-center">
        {pagination && pagination.total > 1 && <div className="pager">
          <span>{pagination.index + 1} / {pagination.total}</span>
          <IconButton icon="up" label="Previous item" keys="k" disabled={pagination.index === 0} onClick={() => pagination.onMove(-1)}/>
          <IconButton icon="down" label="Next item" keys="j" disabled={pagination.index >= pagination.total - 1} onClick={() => pagination.onMove(1)}/>
        </div>}
        {toolbar && <div className="detailTools">{toolbar}</div>}
      </div>
    </header>
    {children}
  </section>;
}

/**
 * One captured action. The title says what happened and where, as plain text (the app's logo is in the breadcrumb);
 * one quiet line under it, starting at the same edge, says who and how it stands (`byline`: the agent, the session,
 * when, the item's chips) and its `facts`. No band or line between them: spacing alone groups them. `actions` stay in
 * a bar at the bottom of the pane while it scrolls.
 */
export function ActivityCard({ title, destination, byline, facts = [], actions, children }: {
  title: string; destination?: string;
  byline: ReactNode; facts?: { icon: IconName; label: string }[];
  actions?: ReactNode; children: ReactNode;
}) {
  return <>
    <div className="detailScroll">
      <article className="reviewCard">
        <div className="reviewBody">
          <h1 className="reviewTitle">
            {title}
            {destination && <><span className="titleDivider">·</span><span className="destination">{destination}</span></>}
          </h1>
          <div className="reviewMeta">
            {byline}
            {facts.map(({ icon, label }) => <span key={label} className="reviewFact"><Icon name={icon} size={13}/>{label}</span>)}
          </div>
          {children}
        </div>
      </article>
    </div>
    {actions && <footer className="reviewBar">{actions}</footer>}
  </>;
}

/** The line under an item's title: the agent, the session, when, then the item's chips (what changed, a link). */
export function ActivityByline({ agent, identity, chips, date, time }: {
  agent: { name: string; service: string }; identity?: ReactNode; chips?: ReactNode; date: string; time: ActivityTime;
}) {
  return <>
    <span className="agent"><Logo name={agent.service} size={14}/>{agent.name}</span>
    {identity}
    <span className="reviewTime">{date}, <time dateTime={time.dateTime}>{time.text}</time></span>
    {chips}
  </>;
}

export function ActivitySection({ title, detail, actions, children }: { title: string; detail?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return <section className="reviewSection">
    <div className="sectionLabel">
      <h2>{title}</h2>
      {(detail || actions) && <div className="sectionMeta">{detail && <span>{detail}</span>}{actions}</div>}
    </div>
    {children}
  </section>;
}

/**
 * The person's own note on an item, at the top of it: a section like the others, no box. Its text sits beside a thin
 * rule in the note color, so it reads as yours. Markdown when read; a plain text field with Save and Cancel when
 * written, like a chat box: Enter saves, Shift+Enter starts a new line, Esc cancels.
 */
export function ItemNote({ text, draft, editing, saving, limit, onDraft, onEdit, onSave, onCancel, onDelete }: {
  text: string; draft: string; editing: boolean; saving: boolean; limit: number;
  onDraft: (text: string) => void; onEdit: () => void; onSave: () => void; onCancel: () => void; onDelete: () => void;
}) {
  return <section className="reviewSection itemNote" data-editing={editing || undefined} aria-label="Your note">
    <div className="sectionLabel">
      <h2>Your note</h2>
      {!editing && <span className="itemNoteActions">
        <IconButton icon="edit" label="Edit note" size="sm" onClick={onEdit}/>
        <IconButton icon="trash" label="Delete note" size="sm" onClick={onDelete}/>
      </span>}
    </div>
    {editing
      ? <>
        <textarea className="uiInput itemNoteText" aria-label="Note" value={draft} autoFocus maxLength={limit} rows={3}
          placeholder="Why you reviewed it, who you asked to fix it, what to check later. Markdown works."
          onChange={(event) => onDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') { event.preventDefault(); onCancel(); }
            // Enter saves; Shift+Enter is a new line. Not while an input method is composing a word (Enter picks it).
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (!saving) onSave(); }
          }}/>
        <footer className="itemNoteFoot">
          <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
          <Button size="sm" variant="primary" disabled={saving} onClick={onSave}>Save</Button>
        </footer>
      </>
      : <div className="itemNoteBody"><RichText>{text}</RichText></div>}
  </section>;
}

export type TimelineEntry = {
  id: string; time: ActivityTime; service: string; title: string; status?: ReactNode;
  /** The item being reviewed. It isn't a link. */
  current?: boolean;
  /** About the same pull request, issue or channel as the item being reviewed. */
  related?: boolean;
  /** A long pause before this action, such as "40 min later". */
  gap?: string;
  href?: string; onOpen?: (event: MouseEvent<HTMLAnchorElement>) => void;
  /** What the step said, shown in the card it opens. */
  preview?: string;
};

/** Pressing a step shows what it said in a card, with Open to go to it. */
function StepPeek({ entry, children }: { entry: TimelineEntry; children: ReactNode }) {
  return <Popover.Root>
    <Popover.Trigger asChild><button type="button" className="timelineRow">{children}</button></Popover.Trigger>
    <Popover.Portal>
      {/* Focus goes to Open, so Enter twice opens the step from the keyboard. */}
      <Popover.Content className="stepPeek" side="bottom" align="start" sideOffset={4} collisionPadding={12}
        onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>("a")?.focus(); }}>
        <div className="stepPeekHead">
          <Logo name={entry.service} size={16}/>
          <strong>{entry.title}</strong>
          <time dateTime={entry.time.dateTime}>{entry.time.text}</time>
        </div>
        {entry.preview && <p className="stepPeekText">{entry.preview}</p>}
        <div className="stepPeekFoot">
          {entry.status}
          <Button asChild size="sm" variant="ghost"><a href={entry.href} onClick={entry.onOpen}>Open<Icon name="right" size={13}/></a></Button>
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

/**
 * What the same agent run did around an item, in order, on a rail: the item ringed in the brand color, actions about
 * the same thing marked, long pauses noted. Pressing another action shows what it said, with Open to go to it.
 */
export function SessionTimeline({ entries, earlier, later, onEarlier, onLater }: {
  entries: TimelineEntry[]; earlier: number; later: number; onEarlier: () => void; onLater: () => void;
}) {
  const more = (count: number, direction: 'earlier' | 'later', onClick: () => void) => count > 0 && <li className="timelineMore">
    <Button size="sm" variant="ghost" onClick={onClick}><Icon name={direction === 'earlier' ? 'up' : 'down'} size={13}/>
      Show {count} {direction}</Button>
  </li>;
  // The time column fits the longest time shown ("14:05", or "12:16 AM" with 12-hour times), so none wraps and titles line up.
  const clock = Math.max(5, ...entries.map(({ time }) => time.text.length));
  return <ol className="timeline" style={{ '--clock': `${clock}ch` } as CSSProperties}>
    {more(earlier, 'earlier', onEarlier)}
    {entries.map((entry) => {
      const row = <>
        <span className="timelineDot" aria-hidden="true"/>
        <time dateTime={entry.time.dateTime}>{entry.time.text}</time>
        <Logo name={entry.service} size={14}/>
        <span className="timelineTitle">{entry.title}</span>
        {!entry.current && entry.related && <Hint label="About the same pull request, issue or channel as this item">
          <span className="timelineRelated" role="img" aria-label="Related"><Icon name="link" size={12}/></span>
        </Hint>}
        <span className="timelineEnd">{entry.current && <span className="timelineHere">This item</span>}{entry.status}</span>
      </>;
      return <li key={entry.id} data-current={entry.current || undefined} data-related={entry.related || undefined}>
        {entry.gap && <span className="timelineGap">{entry.gap}</span>}
        {entry.current || !entry.href
          ? <div className="timelineRow" aria-current={entry.current || undefined}>{row}</div>
          : <StepPeek entry={entry}>{row}</StepPeek>}
      </li>;
    })}
    {more(later, 'later', onLater)}
  </ol>;
}

export type ActivityRowProps = Omit<ComponentPropsWithoutRef<'button'>, 'title' | 'className'> & {
  title: string; service: string; preview?: string; time: ActivityTime;
  /** A short mark before the preview, such as a session's letter. Rows leave it out when it means nothing to the reader. */
  initial?: string;
  unread: boolean; status: ReactNode; active: boolean;
  /** Picked for a bulk action (X, or Ctrl/⌘+click). */
  selected?: boolean;
  /** The first line of the person's note, shown when they point at the note mark. */
  note?: string;
  /** When a snoozed item comes back, shown on its clock mark. */
  snoozed?: string;
};

export const ActivityRow = forwardRef<HTMLButtonElement, ActivityRowProps>(function ActivityRow(
  { title, service, preview, initial, time, unread, status, active, selected, note, snoozed, ...props }, ref,
) {
  return <Button ref={ref} {...props} variant="ghost" className="feedRow" aria-pressed={active} data-selected={selected || undefined} data-read={!unread || undefined}>
    <span className="rowAvatar">
      <Avatar name={service} appearance="activity" decorative fallback={<Logo name={service} size={20}/>}/>
      {selected && <span className="rowSelectMark" aria-hidden="true"><Icon name="check" size={9}/></span>}
      {selected && <span className="sr-only">Selected: </span>}
    </span>
    <span className="rowTitle">
      {/* The title line starts with it, where the description starts too. A drawn circle stays round at any zoom. */}
      {unread && <svg className="unreadDot" viewBox="0 0 8 8" aria-hidden="true"><circle cx="4" cy="4" r="4"/></svg>}
      <span>{title}</span>
    </span>
    <time dateTime={time.dateTime}>{time.text}</time>
    <span className="rowPreview">{initial && <b>{initial}</b>}<span>{preview}</span></span>
    <span className="rowStatus">
      {snoozed && <Hint label={snoozed}><span className="rowSnooze" role="img" aria-label={snoozed}><Icon name="snooze" size={13}/></span></Hint>}
      {note && <Hint label={note}><span className="rowNote" role="img" aria-label={`Note: ${note}`}><Icon name="note" size={13}/></span></Hint>}
      {status}
    </span>
  </Button>;
});

/** A day in the list. Its count shows on hover only: next to a date, a number reads like part of it ("25 Nov 20"). */
export function ActivityGroup({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return <div className="feedGroup">
    <Hint label={`${count} ${count === 1 ? 'action' : 'actions'}`} side="right">
      <h2 className="groupHead">{title}<i className="groupShade" aria-hidden="true"/></h2>
    </Hint>{children}
  </div>;
}

/**
 * A run of work in the list (one session, or one repository), headed like a day: its name and count, what needs a
 * look, and on hover a check that marks it all reviewed. Click the header to fold it.
 */
export function RunGroup({ id, title, detail, count, problems, expanded, onToggle, reviewed, reviewLabel, onReview, children }: {
  id: string; title: string; detail?: string; count: number;
  problems: { label: string; tone: 'bad' | 'warn' }[]; expanded: boolean; onToggle: () => void;
  /** Every loaded action in it is reviewed. */
  reviewed: boolean; reviewLabel: string; onReview: () => void; children: ReactNode;
}) {
  const body = `run-${id}`;
  return <div className="feedGroup runGroup">
    {/* The same header as a day's (groupHead): sticky, no line, a soft shade only while stuck. */}
    <div className="runHead groupHead">
      <h2>
        <button type="button" className="runToggle" aria-expanded={expanded} aria-controls={body} onClick={onToggle}>
          <span className="runChevron"><Icon name="down" size={13}/></span>
          <span className="runTitle">{title}</span><span className="runCount">{count}</span>
          {detail && <span className="runDetail">{detail}</span>}
        </button>
      </h2>
      <span className="runProblems">{problems.map(({ label, tone }) => <span key={label} className={`runProblem ${tone}`}>{label}</span>)}</span>
      {reviewed ? <span className="runReviewSpace" aria-hidden="true"/> : <IconButton className="runReview" icon="checks" size="sm" label={reviewLabel} onClick={onReview}/>}
      <i className="groupShade" aria-hidden="true"/>
    </div>
    {expanded && <div id={body} role="group" aria-label={title}>{children}</div>}
  </div>;
}
