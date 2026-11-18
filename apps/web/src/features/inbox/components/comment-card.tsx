import { Link } from 'react-router';
import { ActivitySection, ActivitySourceLink, Button, FormError, MessageBody, MessagePlaceholder, MessageSurface } from '@reno/ui';
import { agentName, type Action } from '@reno/core';
import type { Id } from '@/lib/convex';
import { useCommentSource } from '../hooks/use-source-checks';

export function CommentCard({ item, workspaceId, connected }: { item: Action; workspaceId?: Id<'workspaces'>; connected: boolean }) {
  const { app, heading, destination, author, time, body, placeholder, canLoad, loading, retry, sourceUrl, connectHref, error } =
    useCommentSource(item, connected, workspaceId);

  return <ActivitySection title={heading} detail={item.tool}>
    <MessageSurface service={item.app} destination={destination} actions={((canLoad && !connected) || sourceUrl || error) && <>
      {canLoad && !connected && <Button asChild size="sm"><Link to={connectHref}>Connect {app}</Link></Button>}
      {error && connected && <Button size="sm" disabled={loading} onClick={retry}>Try again</Button>}
      {sourceUrl && <ActivitySourceLink href={sourceUrl} label={`Open comment in ${app}`}/>}
      <FormError className="w-full">{error}</FormError>
    </>}>
      {body === undefined ? <MessagePlaceholder>{loading ? `Loading comment from ${app}…` : placeholder}</MessagePlaceholder>
        : <MessageBody service={item.agent ?? 'claude'} author={author} via={agentName(item)} time={time}>{body || 'Empty comment body'}</MessageBody>}
    </MessageSurface>
  </ActivitySection>;
}
