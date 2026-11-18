import { Link } from 'react-router';
import {
  ActivityCard, ActivityDetail, ActivitySection, Button, Callout, Chip, Code, DataList, Empty, Icon, IdentityTag, Kbd,
  MessageBody, MessageSurface,
} from '@reno/ui';
import type { Action, Session } from '@reno/core';
import { useReviewPane } from '../hooks/use-review-pane';
import { CommentCard } from './comment-card';
import { SentryCheck } from './sentry-check';
import { ClaimsSection } from './claims-section';

const claude = { name: 'Claude Code', service: 'claude' };

type ReviewProps = {
  item?: Action;
  session?: Session;
  viewTitle: string;
  index: number;
  total: number;
  loading?: boolean;
  sessionHref?: string;
  onSessionLink?: () => void;
  onMove: (amount: number) => void;
  onBack: () => void;
  onReview: () => void;
};

export function ReviewPane({ item, session, loading, viewTitle, index, total, sessionHref, onSessionLink, onMove, onBack, onReview }: ReviewProps) {
  const review = useReviewPane(item, session);
  const body = item && review
    ? <ActivityCard key={item.id} service={review.service} title={review.title} destination={review.destination}
      author={claude} failed={review.failed} facts={review.facts} date={review.date} time={review.time} source={review.source}
      identity={sessionHref
        ? <IdentityTag {...review.session} asChild><Link to={sessionHref} onClick={onSessionLink}>{review.session.label}</Link></IdentityTag>
        : <IdentityTag {...review.session}/>}
      status={<Chip tone={item.reviewed ? 'ok' : 'outline'} icon={item.reviewed ? 'check' : 'clock'}>
        {item.reviewed ? 'Reviewed' : 'Pending review'}
      </Chip>}
      actions={<Button size="sm" variant="primary" onClick={onReview}>
        <Icon name="check" size={14}/>{item.reviewed ? 'Unmark reviewed' : 'Mark reviewed'}<Kbd>E</Kbd>
      </Button>}>
      {review.failed && <Callout tone="bad" icon="alert" title="Failed">{item.error ?? 'The tool reported an error.'}</Callout>}
      {review.showSentryCheck && <SentryCheck item={item} workspaceId={review.workspaceId} connected={review.sourceConnected}/>}
      {review.isComment
        ? <CommentCard item={item} workspaceId={review.workspaceId} connected={review.sourceConnected}/>
        : item.content && <ActivitySection title={review.contentTitle} detail={item.tool}>
          <MessageSurface service={item.app} destination={item.destination || review.app}
            badge={item.refs.messageId ? 'Message captured' : undefined}>
            <MessageBody service={claude.service} author={claude.name} time={review.time}>{item.content}</MessageBody>
          </MessageSurface>
        </ActivitySection>}
      <ClaimsSection item={item} workspaceId={review.workspaceId}/>
      <ActivitySection title="Captured action">
        <DataList items={[
          { label: 'Tool', value: <Code>{item.tool}</Code> },
          { label: 'Destination', value: item.destination || review.app },
          { label: 'Result', value: review.failed ? 'Failed' : 'Succeeded' },
        ]}/>
      </ActivitySection>
    </ActivityCard>
    : loading ? <Empty icon="clock" title="Loading activity">Getting the latest workspace results.</Empty>
      : <Empty icon="inbox" title="No item selected">Select an action to see its details.</Empty>;

  return <ActivityDetail title={viewTitle} current={item && { service: item.app, title: item.title }}
    pagination={item && { index, total, onMove }} onBack={onBack}>
    {body}
  </ActivityDetail>;
}
