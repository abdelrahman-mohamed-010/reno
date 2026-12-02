import { Suspense } from 'react';
import { Link } from 'react-router';
import {
  ActivitySection, Button, Disclosure, DisclosureContent, DisclosureTrigger, Form, FormError, Icon,
  MarkdownEditor, MessageBody, MessagePlaceholder, MessageSkeleton, MessageSurface, RichText,
} from '@reno/ui';
import { agentName, type Action } from '@reno/core';
import type { useMessage } from '../hooks/use-message';
import { CommentMenu } from './comment-menu';
import { EditInPlace } from './edit-in-place';

/**
 * The comment the agent posted on GitHub or Linear, as posted: the record. Its author line is the account that sent it
 * and the agent that wrote it ("You via Claude Code"); after an edit in Reno, just the account. Its own menu has Edit,
 * Copy and Open.
 */
export function CommentCard({ item, message }: { item: Action; message: ReturnType<typeof useMessage> }) {
  const { edit, source, loadCan } = message;
  const { app, heading, author, time, body, placeholder, loading, retry, error, sourceUrl, sourceLabel } = source;
  const visibleBody = edit.current?.body ?? body;
  const editing = message.editing;
  const original = item.agentEdit ? item.agentEdit.original : edit.current ? item.content : undefined;
  const badge = edit.current ? 'Edited in Reno' : item.agentEdit ? 'Edited by agent' : undefined;
  const connect = loadCan.status === 'setup' && loadCan.fix ? loadCan.fix : undefined;

  return <ActivitySection title={heading}>
    <MessageSurface badge={badge}
      menu={<CommentMenu copy={visibleBody ? () => void edit.copy(visibleBody) : undefined} href={sourceUrl} sourceLabel={sourceLabel} service={item.app}
        edit={{ label: 'Edit', icon: 'edit', can: message.editCan, run: message.startEdit, fixHref: message.fixHref }} disabled={editing || edit.loading}/>}
      actions={(connect || error) && <>
        {connect && <Button asChild size="sm"><Link to={message.fixHref(connect)}>{connect.label}</Link></Button>}
        {error && !connect && <Button size="sm" disabled={loading} onClick={retry}>Try again</Button>}
        <FormError className="w-full">{error}</FormError>
      </>}>
      {editing ? <Form className="gap-0" onSubmit={(event) => { event.preventDefault(); edit.submit(); }}>
        <Suspense fallback={<MessageSkeleton label="Loading the editor"/>}>
          <MarkdownEditor key={edit.revision} value={edit.draft ?? ''} onChange={edit.setDraft} onEditable={edit.setEditable} disabled={edit.saving}/>
        </Suspense>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-3 py-2">
          <FormError className="w-full">{edit.saveError ?? edit.loadError}</FormError>
          {edit.stale && <p className="flex w-full flex-wrap items-center gap-2 text-[length:var(--text-sm)] text-warn" role="status">
            This comment changed on {app} after you opened it, so saving would overwrite that change.
            <Button size="sm" type="button" onClick={edit.useLatest}>Use the latest</Button>
          </p>}
          {/* The latest version loads behind the editor: said quietly, in the row's free space, so nothing moves. */}
          <span className="mr-auto text-[length:var(--text-sm)] text-ink-3" role="status">{edit.syncing ? `Checking ${app} for a newer version…` : ''}</span>
          <Button size="sm" type="button" disabled={edit.saving} onClick={edit.cancel}>Cancel</Button>
          {edit.editable && <Button size="sm" type="submit" variant="primary" disabled={!edit.canSave}>{edit.saving ? 'Saving…' : 'Save changes'}</Button>}
        </div>
      </Form> : visibleBody === undefined
        ? loading ? <MessageSkeleton label={`Loading the comment from ${app}`}/> : <MessagePlaceholder>{placeholder}</MessagePlaceholder>
        : <EditInPlace loading={edit.loading} error={edit.loadError} onCancel={edit.cancel}>
          <MessageBody service={item.agent ?? 'claude'} author={author} via={edit.current ? undefined : agentName(item)} time={time}>
            {visibleBody || 'Empty comment body'}
          </MessageBody>
        </EditInPlace>}
      {original && original !== visibleBody && !editing && <Disclosure className="border-t border-line">
        <DisclosureTrigger asChild>
          <Button size="sm" variant="ghost" className="group m-2"><Icon name="down" size={13}/>Original captured text</Button>
        </DisclosureTrigger>
        {/* Laid out exactly like the comment above, one size smaller: paragraphs, lists and links read the same. */}
        <DisclosureContent className="px-4 pb-3"><div className="messageText messageTextSmall"><RichText>{original}</RichText></div></DisclosureContent>
      </Disclosure>}
    </MessageSurface>
  </ActivitySection>;
}
