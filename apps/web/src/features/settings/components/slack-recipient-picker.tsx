import { Button, Field, FormActions, FormError, FormStack, Input, Modal, Select } from '@reno/ui';
import type { SlackDestination } from '@reno/core';
import type { Id } from '@/lib/convex';
import type { Toast } from '@/lib/feedback';
import { useSlackRecipient } from '../hooks/use-slack-recipient';

const methods = [{ value: 'dm', label: 'Direct message' }, { value: 'channel', label: 'Slack channel' }];

export function SlackRecipientPicker({ workspaceId, destination, onClose, onCloseAutoFocus, toast }: {
  workspaceId?: Id<'workspaces'>; destination?: SlackDestination; onClose: () => void; onCloseAutoFocus: () => void; toast: Toast;
}) {
  const { kind, changeKind, directory, filter, setFilter, selected, setSelected, me, visible, error, saving, submit, clear, close, loadMore, retry } =
    useSlackRecipient({ workspaceId, destination, toast, onClose });
  const isChannel = kind === 'channel';
  const entries = isChannel ? 'channels' : 'members';

  return <Modal open onOpenChange={(open) => { if (!open) close(); }}
    onCloseAutoFocus={(event) => { event.preventDefault(); onCloseAutoFocus(); }}
    title="Choose Slack destination" description="Send this workspace’s activity alerts and session summaries to a DM or channel.">
    <FormStack>
      <Field label="Delivery method" disabled={saving}>
        <Select value={kind} options={methods} onChange={changeKind}/>
      </Field>
      <FormError>{error}</FormError>
      {isChannel && <p className="muted">Invite the connected Slack app to the channel you want to use.</p>}
      {directory.data ? <>
        {me && <Button className="justify-start" aria-pressed={selected?.id === me.id} disabled={saving}
          onClick={() => setSelected(me)}>Send to me · {me.name}</Button>}
        {!isChannel && !me && <p className="muted">Choose yourself from the directory if your Reno and Slack emails differ.</p>}
        <Field label={isChannel ? 'Find a Slack channel' : 'Find a Slack member'}>
          <Input type="search" value={filter} onChange={(event) => setFilter(event.currentTarget.value)}/>
        </Field>
        {visible.length ? <div className="grid max-h-44 gap-1 overflow-y-auto" role="group" aria-label={`Slack ${entries}`}>
          {visible.map(({ id, name, detail }) => <Button key={id} variant="ghost" aria-pressed={selected?.id === id} disabled={saving}
            className="min-h-9 min-w-0 justify-start aria-pressed:bg-selected" onClick={() => setSelected({ id, name, detail })}>
            <span className="truncate">{name}</span>{detail && <span className="truncate text-ink-3">{detail}</span>}
          </Button>)}
        </div> : <p className="muted">{`No matching ${entries} on the loaded pages.`}</p>}
        {directory.hasNextPage && <Button disabled={directory.isFetching || saving} onClick={loadMore}>
          {directory.isFetching ? 'Loading…' : `Load more ${entries}`}
        </Button>}
        {selected && <p role="status">Send notifications to {selected.name}</p>}
      </> : directory.isPending ? <p role="status">Loading Slack {entries}…</p> : <Button onClick={retry}>Retry loading {entries}</Button>}
    </FormStack>
    <FormActions>
      {destination && <Button variant="ghost" disabled={saving} onClick={clear}>Clear destination</Button>}
      <Button variant="primary" disabled={!selected || saving} onClick={submit}>{saving ? 'Saving…' : 'Save destination'}</Button>
    </FormActions>
  </Modal>;
}
