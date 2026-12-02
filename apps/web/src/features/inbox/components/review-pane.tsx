import { Link } from 'react-router';
import {
  ActivityByline, ActivityCard, ActivityDetail, Blank, Button, Callout, Chip, Hint, IconButton, IconLink, IdentityTag, ItemNote,
} from '@reno/ui';
import { displayTitle, messageUndoKinds, noteLimit, serviceOf, type Action, type Session } from '@reno/core';
import { PendingChanges } from '@/features/workflows';
import { settingsRoutes, workspaceHref } from '@/lib/routing';
import { useActionMenu } from '../hooks/use-action-menu';
import { useAttentionFlag } from '../hooks/use-attention-flag';
import { useClaims } from '../hooks/use-claims';
import { useConnectNudge } from '../hooks/use-connect-nudge';
import { useLinearIssue } from '../hooks/use-linear-issue';
import { usePullRequest } from '../hooks/use-pull-request';
import { useItemCommands } from '../hooks/use-item-commands';
import { useMessage } from '../hooks/use-message';
import { useRecentItem } from '../hooks/use-recent-item';
import { useItemNote } from '../hooks/use-item-note';
import { useMarkOnView } from '../hooks/use-review-actions';
import { operationChip } from '../lib/row-status';
import { linearIssueKey } from '../lib/linear-issue';
import { useReviewPane } from '../hooks/use-review-pane';
import { snoozeText, useSnooze } from '../hooks/use-snooze';
import { useUndo } from '../hooks/use-undo';
import { useRepeats } from '../hooks/use-repeats';
import { SnoozeMenu } from './snooze-menu';
import { SessionTimelineSection, type OpenItem } from './session-timeline';
import { ActivityActionsMenu } from './action-menu';
import { SentryCheck } from './sentry-check';
import { ClaimsSection, CorrectionConfirm } from './claims-section';
import { ConnectNudge } from './connect-nudge';
import { DetailsSection } from './details-section';
import { LinearIssuePreview, LinearIssueProperties } from './linear-issue-properties';
import { NeedsYou } from './needs-you';
import { PullStateTool, ReviewersTool } from './pull-request-popover';
import { RepeatsConfirm } from './repeats-confirm';
import { Record } from './record';
import { UndoTool } from './undo-tool';
import { ActivitySkeleton } from './skeletons';

type Review = NonNullable<ReturnType<typeof useReviewPane>>;

/**
 * A chip in the header only when something happened to the item since the agent did it (undone, deleted, edited) or
 * it's a risky database change. An ordinary posted item, a failure ("What needs you" says it) and "can't tell" get none.
 */
function changeChip(item: Action, status: Review['status']) {
  // A failed call that the agent redid, or that may have failed in a later command: quiet, like the row's chip.
  if (item.result !== 'ok' && (item.redoneBy || item.resultUnsure)) {
    return { label: item.redoneBy ? 'Done on retry' : 'Result unclear', tone: 'mute' as const, detail: status.text };
  }
  if (item.result !== 'ok' || status.tone === 'ok' || status.icon === 'help') return undefined;
  const label = status.icon === 'undo' ? 'Undone'
    : status.icon === 'trash' ? item.live?.by === 'agent' ? 'Deleted by the agent' : 'Deleted'
      : status.icon === 'edit' ? 'Edited after posting'
        : item.app === 'database' ? item.refs.destructive ? 'Deletes data' : 'Production' : operationChip(item)?.label;
  // Red only for a change that deleted data or infrastructure; other changes are amber or quiet.
  const tone = label === 'Deletes data' || label === 'Deletes' ? 'bad' as const : status.tone === 'warn' ? 'warn' as const : 'mute' as const;
  return label && { label, tone, detail: status.text };
}

/**
 * One item, in the order a reviewer reads it: what happened (once), what needs you now, the record as it was sent and
 * what happened to it since, what it said about PRs and tickets, the session around it, and the details, folded away.
 * The actions stay in a bar at the bottom.
 */
function ItemBody({ item, session, review, sessionHref, onSessionLink, openItem, note, menu, snooze, claims, undo, repeats }: {
  item: Action; session?: Session; review: Review; sessionHref?: string; onSessionLink?: () => void; openItem: OpenItem;
  note: ReturnType<typeof useItemNote>; menu: ReturnType<typeof useActionMenu>;
  snooze: ReturnType<typeof useSnooze>; claims: ReturnType<typeof useClaims>;
  undo: ReturnType<typeof useUndo>; repeats: ReturnType<typeof useRepeats>;
}) {
  const message = useMessage(item, review.content, review.workspaceId);
  const linear = useLinearIssue(item, review.sourceConnected);
  const nudge = useConnectNudge(item);
  // Linear isn't connected: the issue's row keeps its place, named, and asks instead of the line at the end.
  const unreadIssue = nudge?.provider === 'linear' ? linearIssueKey(item) : undefined;
  const { status } = review;
  const statusLink = status.link && openItem(status.link.actionId);
  const change = changeChip(item, status);
  // The most useful action for what needs you: post the correction for what didn't match, or ask the agent to fix a failure.
  const correctable = review.needs?.lines.some(({ key }) => key === 'false')
    ? claims.claims?.find((claim) => claim.state === 'false' && !claim.resolved && claims.correction(claim).ready) : undefined;
  // A posted key first: deleting it (then replacing the key) is the most urgent. Undo's own confirm asks.
  const needs = (key: string) => review.needs?.lines.some((line) => line.key === key);
  const deletesKey = needs('secret') && !item.undone && undo.plan && messageUndoKinds.has(undo.plan.kind) ? undo.plan : undefined;
  const action = deletesKey ? { label: `${deletesKey.label}…`, icon: 'trash' as const, run: undo.ask }
    : correctable ? { label: 'Post the correction…', icon: 'send' as const, run: () => claims.askToPost(correctable.id) }
      : needs('repeats') && repeats.ready && repeats.extra > 0
        ? { label: repeats.extra === 1 ? 'Delete the extra copy…' : `Delete the ${repeats.extra} extra copies…`, icon: 'trash' as const, run: repeats.ask }
        : review.failed && review.needs && menu.copyPrompt ? { label: 'Copy a prompt to fix it', icon: 'terminal' as const, run: menu.copyPrompt } : undefined;
  return <ActivityCard key={item.id} title={review.title} destination={review.destination} facts={review.facts}
    byline={<ActivityByline agent={review.agent} date={review.date} time={review.time}
      identity={sessionHref
        ? <IdentityTag {...review.session} hint="Show every action from this session" asChild>
          <Link to={sessionHref} onClick={onSessionLink}><span>{review.session.label}</span></Link>
        </IdentityTag>
        : <IdentityTag {...review.session}/>}
      chips={<>
        {/* Reviewed or not shows in the list (the dot); the ⋯ menu and E change it. */}
        {change && <Hint label={change.detail}><span><Chip tone={change.tone}>{change.label}</Chip></span></Hint>}
        {statusLink && <Link className="inlineLink text-[length:var(--text-xs)]" to={statusLink.href} onClick={statusLink.onOpen}>{status.link!.label}</Link>}
      </>}/>}>
    {(note.editing || note.text) && <ItemNote text={note.text} draft={note.draft} editing={note.editing} saving={note.saving} limit={noteLimit}
      onDraft={note.change} onEdit={note.edit} onSave={note.save} onCancel={note.cancel} onDelete={note.remove}/>}
    {item.snoozed && <Callout tone="info" icon="snooze" title="Snoozed" className="mt-(--space-7)">
      <span className="flex flex-wrap items-center justify-between gap-(--space-4)">Out of Needs attention {snoozeText(item.snoozed)}.
        <Button size="sm" onClick={snooze.wake}>Wake it now</Button></span>
    </Callout>}
    <NeedsYou needs={review.needs} resolved={review.resolved} action={action} rulesHref={workspaceHref(settingsRoutes.rules, review.workspaceId)}/>
    <PendingChanges actionId={item.id} workspaceId={review.workspaceId}/>
    <Record item={item} review={review} message={message} openItem={openItem} properties={unreadIssue && nudge
      ? <LinearIssuePreview issueKey={unreadIssue} nudge={nudge}/> : <LinearIssueProperties linear={linear}/>}/>
    {review.showSentryCheck && <SentryCheck item={item} workspaceId={review.workspaceId} connected={review.sourceConnected}/>}
    <ClaimsSection state={claims} posted={correctable?.id}/>
    <SessionTimelineSection item={item} session={session} workspaceId={review.workspaceId} openItem={openItem} sessionHref={sessionHref}/>
    <DetailsSection details={review.details}/>
    {!unreadIssue && <ConnectNudge nudge={nudge}/>}
    <CorrectionConfirm state={claims}/>
    <RepeatsConfirm repeats={repeats}/>
  </ActivityCard>;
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
  /** E (and Mark reviewed in the menu) also opens the next item to review, as in the inbox. */
  advance?: boolean;
  /** Mark the item reviewed once it has been open a moment: only one the person opened, not one shown on its own. */
  markOnView?: boolean;
  onBack: () => void;
  onReview: () => void;
  /** Brings the pane into view on a phone, for a shortcut that acts on it. */
  onShow?: () => void;
  /** After snoozing, such as moving on to the next item in Needs attention. */
  onSnoozed?: (item: Action) => (() => void) | undefined;
};

export function ReviewPane({ item, session, loading, expanded, onExpand, viewTitle, pager, sessionHref, onSessionLink, openItem, advance, markOnView = true, onBack, onReview, onShow, onSnoozed }: ReviewProps) {
  const review = useReviewPane(item, session);
  const note = useItemNote(item);
  const undo = useUndo(item, review?.workspaceId);
  const repeats = useRepeats(item, review?.workspaceId);
  const menu = useActionMenu(item, review?.claims, review?.source?.href);
  const pull = usePullRequest(item);
  const flagFor = useAttentionFlag();
  const snooze = useSnooze(item, review?.claims, onSnoozed);
  const claims = useClaims(item, review?.claims, review?.workspaceId);
  useRecentItem(item);
  useMarkOnView(markOnView ? item : undefined);
  useItemCommands({ item, advance, onReview, onMove: pager?.onMove, onShow, note, undo, menu, snooze, source: review?.source });
  const body = item && review
    ? <ItemBody key={item.id} item={item} session={session} review={review} sessionHref={sessionHref} onSessionLink={onSessionLink} openItem={openItem}
      note={note} menu={menu} snooze={snooze} claims={claims} undo={undo} repeats={repeats}/>
    : loading ? <ActivitySkeleton/>
      : <Blank icon="inbox" label="No item selected"/>;

  return <ActivityDetail title={viewTitle} current={item && { service: serviceOf(item), title: displayTitle(item) }}
    pagination={item && pager} onBack={onBack} toolbar={(item || expanded) && <>
      {/* Every tool keeps its place from item to item: one that can't run here stays, off, and says why. The pull request
          tools (its state, which moves an open one back to draft, and Reviewers) mean something only on a pull request,
          so they show only there, first, where they move nothing else. */}
      {item && pull.target && <><PullStateTool pull={pull}/><ReviewersTool pull={pull}/></>}
      {item && (review?.source ? <IconLink icon="arrow" label={review.source.label} href={review.source.href} keys="o"/>
        : <IconButton icon="arrow" label={review?.noSource ?? 'Open'} aria-disabled="true"/>)}
      {item && <UndoTool undo={undo}/>}
      {item && <SnoozeMenu snooze={snooze}/>}
      {item && <IconButton icon="note" label={note.text ? 'Edit your note' : 'Add a note'} keys="n" className="noteToggle"
        aria-pressed={note.editing} data-has-note={note.text ? '' : undefined} onClick={note.toggle}/>}
      {onExpand && (item || expanded) && <IconButton icon={expanded ? 'minimize' : 'maximize'}
        label={expanded ? 'Show sidebar' : 'Expand review'} aria-pressed={Boolean(expanded)} onClick={onExpand}/>}
      {item && <ActivityActionsMenu menu={menu} source={review?.source} service={serviceOf(item)}
        review={{ reviewed: Boolean(item.reviewed), toggle: onReview }} attention={flagFor(item)}/>}
    </>}>
    {body}
  </ActivityDetail>;
}
