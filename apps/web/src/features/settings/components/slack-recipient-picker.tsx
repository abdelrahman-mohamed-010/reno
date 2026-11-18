import { Button, Callout, Code, Field, FormActions, FormStack, Icon, IconButton, Input, Modal, Select } from '@reno/ui';
import type { SlackDestination } from '@reno/core';
import type { Id } from '@/lib/convex';
import type { Toast } from '@/lib/feedback';
import { useSlackRecipient } from '../hooks/use-slack-recipient';

const methods = [{ value: 'dm', label: 'Direct message' }, { value: 'channel', label: 'Slack channel' }];

export function SlackRecipientPicker({ workspaceId, destination, onClose, onCloseAutoFocus, toast }: {
  workspaceId?: Id<'workspaces'>; destination?: SlackDestination; onClose: () => void; onCloseAutoFocus: () => void; toast: Toast;
}) {
  const { kind, changeKind, directory, filter, setFilter, filterInput, clearFilter, selected, setSelected, me, visible, error, saving, submit, clear, close, loadMore, retry } =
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
      {isChannel && <Callout size="sm">
        In Slack, run <Code>/invite</Code> in the channel and select the bot you connected to Reno. Then refresh the list.
      </Callout>}
      {error && <Callout tone="bad" size="sm" role="alert">{error}</Callout>}
      {directory.data ? <>
        {me && <Button className="justify-start aria-pressed:bg-hover" aria-pressed={selected?.id === me.id} disabled={saving}
          onClick={() => setSelected(me)}><Icon name="user" size={14}/>Send to me · {me.name}</Button>}
        <div className={isChannel ? 'grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2' : undefined}>
          <Field label={isChannel ? 'Find a Slack channel' : 'Find a Slack member'} disabled={saving}
            description={!isChannel && !me ? 'Search for your name if your Reno and Slack emails differ.' : undefined}>
            <div className="relative">
              <Input ref={filterInput} role="searchbox" inputMode="search" autoComplete="off" className="pr-9" value={filter}
                onChange={(event) => setFilter(event.currentTarget.value)}/>
              {filter && <IconButton icon="x" label="Clear search" size="sm" disabled={saving} onClick={clearFilter}
                className="absolute inset-y-0 right-1 my-auto size-6 min-h-0 text-ink-3"/>}
            </div>
          </Field>
          {isChannel && <IconButton icon="refresh" label="Refresh channels" boxed className="size-8"
            disabled={directory.isFetching || saving} onClick={retry}/>}
        </div>
        {visible.length ? <div className="max-h-44 divide-y divide-line-2 overflow-y-auto rounded-(--radius-card) border border-line" role="group" aria-label={`Slack ${entries}`}>
          {visible.map(({ id, name, detail }) => <Button key={id} variant="ghost" aria-pressed={selected?.id === id} disabled={saving}
            className="min-h-9 w-full min-w-0 justify-start rounded-none text-left font-normal aria-pressed:bg-hover aria-pressed:text-ink"
            onClick={() => setSelected({ id, name, detail })}>
            <span className="truncate">{name}</span>{detail && <span className="truncate text-sm text-ink-3">{detail}</span>}
            {selected?.id === id && <span className="ml-auto"><Icon name="check" size={14}/></span>}
          </Button>)}
        </div> : <span className="px-1 py-2 text-sm text-ink-3">{filter.trim() ? `No matching ${entries} in this list.` : `No ${entries} available yet.`}</span>}
        {directory.hasNextPage && <Button variant="ghost" size="sm" className="justify-self-start" disabled={directory.isFetching || saving} onClick={loadMore}>
          {directory.isFetching ? 'Loading…' : `Load more ${entries}`}
        </Button>}
      </> : directory.isPending ? <span className="text-sm text-ink-3" role="status">Loading Slack {entries}…</span>
        : <Button size="sm" className="justify-self-start" onClick={retry}>Retry loading {entries}</Button>}
    </FormStack>
    <FormActions>
      {destination && <Button variant="ghost" className="mr-auto" disabled={saving} onClick={clear}>Clear destination</Button>}
      <Button variant="primary" disabled={!selected || saving} onClick={submit}>{saving ? 'Saving…' : 'Save destination'}</Button>
    </FormActions>
  </Modal>;
}
