import { Link } from 'react-router';
import {
  ActivityCard, ActivityDetail, ActivitySection, Button, Callout, Chip, Code, DataList, Empty, Hint, Icon, IconButton, IconLink, IdentityTag, ItemNote,
  MessageBody, MessageSurface,
} from '@reno/ui';
import { agentName, displayTitle, flagLabel, flagReasons, noteLimit, serviceOf, type Action, type Session } from '@reno/core';
import { PendingChanges } from '@/features/workflows';
import { useActionMenu } from '../hooks/use-action-menu';
import { useItemCommands } from '../hooks/use-item-commands';
import { useRecentItem } from '../hooks/use-recent-item';
import { useItemNote } from '../hooks/use-item-note';
import { useReviewPane } from '../hooks/use-review-pane';
import { snoozeText, useSnooze } from '../hooks/use-snooze';
import { useUndo } from '../hooks/use-undo';
import { SnoozeMenu } from './snooze-menu';
import { SessionTimelineSection, type OpenItem } from './session-timeline';
import { CommentCard } from './comment-card';
import { SlackMessage } from './slack-message';
import { ActivityActionsMenu } from './action-menu';
import { SentryCheck } from './sentry-check';
import { ClaimsSection } from './claims-section';
import { ConnectNudge } from './connect-nudge';
import { UndoButton } from './undo-button';
import { ActivitySkeleton } from './skeletons';

const authorOf = (item: Action) => ({ name: agentName(item), service: item.agent ?? 'claude' });

function CapturedAction({ item, undone, place, failed, slackLookup }: {
  item: Action; undone?: string; place: string; failed: boolean; slackLookup?: { message?: string; retry?: () => void };
}) {
  return <ActivitySection title="Captured action">
    <DataList items={[
      { label: 'Tool', value: <Code>{item.tool}</Code> },
      { label: 'Destination', value: <>
        {place}
        {slackLookup?.message && <p className="mt-1 text-ink-3" role="status">{slackLookup.message}</p>}
        {slackLookup?.retry && <Button className="mt-2" size="sm" onClick={slackLookup.retry}>Retry lookup</Button>}
      </> },
      ...(item.refs.environment ? [{ label: 'Environment', value: item.refs.environment === 'production' ? 'Production' : 'Staging' }] : []),
      { label: 'Result', value: failed ? 'Failed' : 'Succeeded' },
      ...(undone ? [{ label: 'Undo', value: undone }] : []),
    ]}/>
  </ActivitySection>;
}

/** Why the item is in Needs attention: Reno's own rules, your capture rules, or a workflow. */
function FlagReasons({ item }: { item: Action }) {
  const reasons = flagReasons(item);
  if (!reasons.length) return null;
  return <div className="mt-(--space-7) flex flex-wrap gap-(--space-3)" aria-label="Why it needs attention">
    {reasons.map((reason) => <Chip key={flagLabel(reason)} tone="warn" icon="flag">{flagLabel(reason)}</Chip>)}
  </div>;
}

type ReviewProps = {
  item?: Action;
  session?: Session;
  viewTitle: string;
  /** Where the item is in the list, with J and K to move through it. Left out on a page of its own. */
  pager?: { index: number; total: number; onMove: (amount: number) => void };
  loading?: boolean;
  expanded?: boolean;
  onExpand?: () => void;
  sessionHref?: string;
  onSessionLink?: () => void;
  /** Opens another item of the same session from its timeline. */
  openItem: OpenItem;
  /** E (and the button) also opens the next item to review, as in the inbox. */
  advance?: boolean;
  onBack: () => void;
  onReview: () => void;
  /** Brings the pane into view on a phone, for a shortcut that acts on it. */
  onShow?: () => void;
  /** After snoozing, such as moving on to the next item in Needs attention. */
  onSnoozed?: (item: Action) => (() => void) | undefined;
};

export function ReviewPane({ item, session, loading, expanded, onExpand, viewTitle, pager, sessionHref, onSessionLink, openItem, advance, onBack, onReview, onShow, onSnoozed }: ReviewProps) {
  const review = useReviewPane(item, session);
  const note = useItemNote(item);
  const undo = useUndo(item, review?.workspaceId);
  const menu = useActionMenu(item, review?.claims, review?.source?.href);
  const snooze = useSnooze(item, review?.claims, onSnoozed);
  useRecentItem(item);
  useItemCommands({ item, advance, onReview, onMove: pager?.onMove, onShow, note, undo, menu, snooze, source: review?.source });
  const body = item && review
    ? <ActivityCard key={item.id} service={review.service} title={review.title} destination={review.destination}
      author={authorOf(item)} facts={review.facts} date={review.date} time={review.time}
      identity={sessionHref
        ? <IdentityTag {...review.session} asChild><Link to={sessionHref} onClick={onSessionLink}>{review.session.label}</Link></IdentityTag>
        : <IdentityTag {...review.session}/>}
      status={<Chip tone={item.reviewed ? 'ok' : 'mute'}>
        {item.reviewed ? 'Reviewed' : 'Pending review'}
      </Chip>}
      actions={<>
        <Hint label={item.reviewed ? 'Unmark reviewed' : advance ? 'Mark reviewed and open the next' : 'Mark reviewed'} keys="e">
          <Button size="sm" variant={item.reviewed ? 'default' : 'primary'} onClick={onReview}>
            <Icon name={item.reviewed ? 'check' : 'good'} size={14}/>{item.reviewed ? 'Unmark reviewed' : 'Mark reviewed'}
          </Button>
        </Hint>
        <UndoButton undo={undo}/>
      </>}>
      {(note.editing || note.text) && <ItemNote text={note.text} draft={note.draft} editing={note.editing} saving={note.saving} limit={noteLimit}
        onDraft={note.change} onEdit={note.edit} onSave={note.save} onCancel={note.cancel} onDelete={note.remove}/>}
      {item.snoozed && <Callout tone="info" icon="snooze" title="Snoozed" className="mt-(--space-7)">
        <span className="flex flex-wrap items-center justify-between gap-(--space-4)">Out of Needs attention {snoozeText(item.snoozed)}.
          <Button size="sm" onClick={snooze.wake}>Wake it now</Button></span>
      </Callout>}
      {review.failed && <Callout tone="bad" icon="alert" title="Failed" className="mt-(--space-7)">{item.error ?? 'The tool reported an error.'}</Callout>}
      <FlagReasons item={item}/>
      <PendingChanges actionId={item.id} workspaceId={review.workspaceId}/>
      <ClaimsSection item={item} workspaceId={review.workspaceId} claims={review.claims}/>
      {review.showSentryCheck && <SentryCheck item={item} workspaceId={review.workspaceId} connected={review.sourceConnected}/>}
      {item.app === 'database' && item.content ? <ActivitySection title="Statement" detail={item.tool}><pre className="command">{item.content}</pre></ActivitySection>
        : review.isComment
        ? <CommentCard item={item} workspaceId={review.workspaceId} connected={review.sourceConnected}/>
        : item.app === 'slack' && item.type === 'message' && (item.content || item.agentEdit || item.commentEdit)
        ? <SlackMessage item={item} workspaceId={review.workspaceId} title={review.contentTitle} place={review.place} badge={review.contentBadge}
          author={item.refs.author ?? 'You'} via={authorOf(item).name} service={authorOf(item).service} time={review.time}
          content={review.content} href={review.source?.href}/>
        : (item.content || item.agentEdit) && <ActivitySection title={review.contentTitle} detail={item.tool}>
          <MessageSurface service={item.app} destination={review.place} badge={review.contentBadge}>
            <MessageBody service={authorOf(item).service} author={item.refs.author ?? 'You'} via={authorOf(item).name} time={review.time}>
              {review.content === undefined ? 'Edited message text was unavailable.' : review.content || 'Empty message body'}
            </MessageBody>
          </MessageSurface>
        </ActivitySection>}
      <SessionTimelineSection item={item} session={session} workspaceId={review.workspaceId} openItem={openItem} sessionHref={sessionHref}/>
      <CapturedAction item={item} undone={undo.undone || undefined} place={review.place} failed={review.failed} slackLookup={review.slackLookup}/>
      <ConnectNudge item={item}/>
    </ActivityCard>
    : loading ? <ActivitySkeleton/>
      : <Empty icon="inbox" title="No item selected">Select an action to see its details.</Empty>;

  return <ActivityDetail title={viewTitle} current={item && { service: serviceOf(item), title: displayTitle(item) }}
    pagination={item && pager} onBack={onBack} toolbar={(item || expanded) && <>
      {item && review?.source && <IconLink icon="arrow" label={review.source.label} href={review.source.href} keys="o"/>}
      {item && <SnoozeMenu snooze={snooze}/>}
      {item && <IconButton icon="note" label={note.text ? 'Edit your note' : 'Add a note'} keys="n" className="noteToggle"
        aria-pressed={note.editing} data-has-note={note.text ? '' : undefined} onClick={note.toggle}/>}
      {onExpand && (item || expanded) && <IconButton icon={expanded ? 'minimize' : 'maximize'}
        label={expanded ? 'Show sidebar' : 'Expand review'} aria-pressed={Boolean(expanded)} onClick={onExpand}/>}
      {item && <ActivityActionsMenu menu={menu} source={review?.source} service={serviceOf(item)}/>}
    </>}>
    {body}
  </ActivityDetail>;
}
