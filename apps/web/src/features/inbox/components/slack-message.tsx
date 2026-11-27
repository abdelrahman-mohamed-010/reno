import { ActivitySection, Button, Form, FormError, MessageBody, MessageSurface, SlackTextEditor } from '@reno/ui';
import type { useMessage } from '../hooks/use-message';
import { CommentMenu } from './comment-menu';
import { EditInPlace } from './edit-in-place';

/** The message the agent sent to Slack as you, as it was sent: the record, with its own menu (Edit, Copy, Open in Slack). */
export function SlackMessage({ message, title, badge, author, via, service, time, href }: {
  message: ReturnType<typeof useMessage>; title: string; badge?: string; href?: string;
  author: string; via: string; service: string; time: { text: string; dateTime: string };
}) {
  const { edit, editing, slackText: text } = message;
  return <ActivitySection title={title}>
    <MessageSurface badge={edit.current ? 'Edited in Reno' : badge}
      menu={<CommentMenu label="Message options" copy={text ? () => void edit.copy(text) : undefined} href={href} sourceLabel="Open in Slack" service="slack"
        edit={{ label: 'Edit', icon: 'edit', can: message.editCan, run: () => edit.open(), fixHref: message.fixHref }} disabled={editing || edit.loading}/>}>
      {editing ? <Form className="gap-0" onSubmit={(event) => { event.preventDefault(); edit.submit(); }}>
        <SlackTextEditor value={edit.draft ?? ''} onChange={edit.setDraft} disabled={edit.saving}/>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-3 py-2">
          <FormError className="w-full">{edit.saveError}</FormError>
          <Button size="sm" type="button" disabled={edit.saving} onClick={edit.cancel}>Cancel</Button>
          <Button size="sm" type="submit" variant="primary" disabled={!edit.canSave}>{edit.saving ? 'Saving…' : 'Save changes'}</Button>
        </div>
      </Form> : <EditInPlace loading={edit.loading} error={edit.loadError} onCancel={edit.cancel}>
        <MessageBody service={service} author={author} via={edit.current ? undefined : via} time={time}>
          {text === undefined ? 'Edited message text was unavailable.' : text || 'Empty message body'}
        </MessageBody>
      </EditInPlace>}
    </MessageSurface>
  </ActivitySection>;
}
