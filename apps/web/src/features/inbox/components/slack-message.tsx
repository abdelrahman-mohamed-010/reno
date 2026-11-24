import { ActivitySection, Button, Form, FormError, MessageBody, MessageSkeleton, MessageSurface, SlackTextEditor } from '@reno/ui';
import type { Action } from '@reno/core';
import type { Id } from '@/lib/convex';
import { useSlackMessage } from '../hooks/use-slack-message';
import { CommentMenu } from './comment-menu';

/** The message the agent sent to Slack as you, with Edit, Copy and Open in Slack. */
export function SlackMessage({ item, workspaceId, title, place, badge, author, via, service, time, content, href }: {
  item: Action; workspaceId?: Id<'workspaces'>; title: string; place: string; badge?: string;
  author: string; via?: string; service: string; time: { text: string; dateTime: string }; content?: string; href?: string;
}) {
  const { edit, editing, text, edited, setupHref } = useSlackMessage(item, content, workspaceId);
  return <ActivitySection title={title} detail={item.tool}>
    <MessageSurface service="slack" destination={place} badge={editing ? 'Editing' : edited ? 'Edited in Reno' : badge} showBadgeOnMobile
      menu={<CommentMenu label="Message options" copy={text ? () => void edit.copy(text) : undefined} edit={edit.canEdit ? edit.open : undefined}
        setup={setupHref ? { href: setupHref, label: 'Add your Slack account to edit' } : undefined}
        href={href} sourceLabel="Open in Slack" service="slack" disabled={editing || edit.loading}/>}
      actions={edit.loadError && <FormError className="w-full">{edit.loadError}</FormError>}>
      {editing ? <Form className="gap-0" onSubmit={(event) => { event.preventDefault(); edit.submit(); }}>
        <SlackTextEditor value={edit.draft ?? ''} onChange={edit.setDraft} disabled={edit.saving}/>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-3 py-2">
          <FormError className="w-full">{edit.saveError}</FormError>
          <Button size="sm" type="button" disabled={edit.saving} onClick={edit.cancel}>Cancel</Button>
          <Button size="sm" type="submit" variant="primary" disabled={!edit.canSave}>{edit.saving ? 'Saving…' : 'Save changes'}</Button>
        </div>
      </Form> : edit.loading ? <MessageSkeleton label="Loading the message from Slack"/>
        : <MessageBody service={service} author={author} via={edited ? undefined : via} time={time}>
          {text === undefined ? 'Edited message text was unavailable.' : text || 'Empty message body'}
        </MessageBody>}
    </MessageSurface>
  </ActivitySection>;
}
