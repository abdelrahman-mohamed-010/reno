import { Suspense } from 'react';
import { Link } from 'react-router';
import {
  ActivitySection, Button, Disclosure, DisclosureContent, DisclosureTrigger, Form, FormError, Icon,
  MarkdownEditor, MessageBody, MessagePlaceholder, MessageSkeleton, MessageSurface, RichText,
} from '@reno/ui';
import { agentName, type Action } from '@reno/core';
import type { Id } from '@/lib/convex';
import { useCommentEdit } from '../hooks/use-comment-edit';
import { useCommentSource } from '../hooks/use-source-checks';
import { CommentMenu } from './comment-menu';

export function CommentCard({ item, workspaceId, connected }: { item: Action; workspaceId?: Id<'workspaces'>; connected: boolean }) {
  const { app, heading, destination, author, time, body, placeholder, canLoad, loading, retry, sourceUrl, sourceLabel, connectHref, error } =
    useCommentSource(item, connected, workspaceId);
  const edit = useCommentEdit(item, connected, workspaceId);
  const visibleBody = edit.current?.body ?? body;
  const editing = edit.draft !== undefined;
  const original = item.agentEdit ? item.agentEdit.original : edit.current ? item.content : undefined;
  const badge = edit.current ? 'Edited in Reno' : item.agentEdit ? 'Edited by agent' : undefined;

  return <ActivitySection title={heading} detail={item.tool}>
    <MessageSurface service={item.app} destination={destination} badge={badge} showBadgeOnMobile
      menu={(visibleBody || edit.canEdit || sourceUrl) ? <CommentMenu copy={visibleBody ? () => void edit.copy(visibleBody) : undefined}
        edit={edit.canEdit ? edit.open : undefined} href={sourceUrl} sourceLabel={sourceLabel} service={item.app} disabled={editing || edit.loading}/> : undefined}
      actions={((canLoad && !connected) || error || edit.loadError) && <>
      {canLoad && !connected && <Button asChild size="sm"><Link to={connectHref}>Connect {app}</Link></Button>}
      {error && connected && <Button size="sm" disabled={loading} onClick={retry}>Try again</Button>}
      <FormError className="w-full">{edit.loadError ?? error}</FormError>
    </>}>
      {edit.draft !== undefined ? <Form className="gap-0" onSubmit={(event) => { event.preventDefault(); edit.submit(); }}>
        <Suspense fallback={<MessageSkeleton label="Loading the editor"/>}>
          <MarkdownEditor value={edit.draft} onChange={edit.setDraft} disabled={edit.saving}/>
        </Suspense>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-3 py-2">
          <FormError className="w-full">{edit.saveError}</FormError>
          <Button size="sm" type="button" disabled={edit.saving} onClick={edit.cancel}>Cancel</Button>
          <Button size="sm" type="submit" variant="primary" disabled={!edit.canSave}>{edit.saving ? 'Saving…' : 'Save changes'}</Button>
        </div>
      </Form> : visibleBody === undefined
        ? loading ? <MessageSkeleton label={`Loading the comment from ${app}`}/> : <MessagePlaceholder>{placeholder}</MessagePlaceholder>
        : <MessageBody service={item.agent ?? 'claude'} author={author} via={edit.current ? undefined : agentName(item)} time={time}>
          {visibleBody || 'Empty comment body'}
        </MessageBody>}
      {edit.loading && <MessageSkeleton label="Loading the latest comment"/>}
      {original && original !== visibleBody && !editing && <Disclosure className="border-t border-line">
        <DisclosureTrigger asChild>
          <Button size="sm" variant="ghost" className="group m-2"><Icon name="down" size={13}/>Original captured text</Button>
        </DisclosureTrigger>
        <DisclosureContent className="px-4 pb-3"><RichText>{original}</RichText></DisclosureContent>
      </Disclosure>}
    </MessageSurface>
  </ActivitySection>;
}
