import { Button, Callout, Code, Icon, IconButton, Input } from '@reno/ui';
import type { SlackTarget } from '@reno/core';
import type { Id } from '@/lib/convex';
import { useSlackTargetPicker } from '../hooks/use-slack-target';
import { SlackListSkeleton } from './skeletons';

const kinds = [{ value: 'dm', label: 'Direct message' }, { value: 'channel', label: 'Channel' }] as const;

/**
 * Where a Slack step sends, in a popover under the field: a member (a DM) or a channel. Picking one applies it, like
 * any other picker; nothing is saved until the step is. With `only`, it lists one kind and marks every `chosen` entry,
 * for a rule that picks several channels or people.
 */
export function SlackTargetPicker({ workspaceId, value, onPick, only, chosen }: {
  workspaceId?: Id<'workspaces'>; value: SlackTarget | null; onPick: (target: SlackTarget) => void; only?: SlackTarget['kind']; chosen?: string[];
}) {
  const picker = useSlackTargetPicker({ workspaceId, value, onPick, only, chosen });
  const { kind, directory, selected, me, visible } = picker;
  const isChannel = kind === 'channel';
  const entries = isChannel ? 'channels' : 'members';
  const option = (entry: { id: string; name: string; detail?: string }, icon?: 'user') => <Button key={entry.id} variant="ghost" className="wfSlackOption"
    aria-pressed={selected.has(entry.id)} onClick={() => picker.pick(entry)}>
    {icon && <Icon name={icon} size={14}/>}
    <span className="wfSlackName">{entry.name}</span>{entry.detail && <span className="wfSlackDetail">{entry.detail}</span>}
    {selected.has(entry.id) && <Icon name="check" size={14}/>}
  </Button>;
  return <div className="wfSlackPicker">
    {!only && <div className="wfSegment" role="group" aria-label="Send as">
      {kinds.map((choice) => <Button key={choice.value} size="sm" variant="ghost" aria-pressed={kind === choice.value}
        onClick={() => picker.changeKind(choice.value)}>{choice.label}</Button>)}
    </div>}
    <div className="wfSlackSearch">
      <Icon name="search" size={14}/>
      <Input ref={picker.filterInput} role="searchbox" inputMode="search" autoComplete="off" value={picker.filter}
        aria-label={isChannel ? 'Find a Slack channel' : 'Find a Slack member'} placeholder={isChannel ? 'Find a channel' : 'Find a member'}
        onChange={(event) => picker.setFilter(event.currentTarget.value)}/>
      {picker.filter && <IconButton icon="x" label="Clear search" size="sm" className="wfSlackClear" onClick={picker.clearFilter}/>}
      {isChannel && <IconButton icon="refresh" label="Refresh channels" boxed disabled={directory.isFetching} onClick={picker.retry}/>}
    </div>
    {picker.error && <Callout tone="bad" size="sm" role="alert">{picker.error}</Callout>}
    {directory.data
      ? <div className="wfSlackList uiScroll" role="group" aria-label={`Slack ${entries}`}>
        {me && !picker.filter.trim() && option({ id: me.id, name: only ? 'You' : 'Send to me', detail: me.name }, 'user')}
        {visible.map((entry) => option(entry))}
        {!visible.length && <p className="wfSlackEmpty">{picker.filter.trim() ? `No matching ${entries}.` : `No ${entries} available yet.`}</p>}
        {directory.isFetchingNextPage ? <SlackListSkeleton label={`Loading more Slack ${entries}`}/>
          : directory.hasNextPage && <Button variant="ghost" size="sm" className="justify-self-start" onClick={picker.loadMore}>Load more {entries}</Button>}
      </div>
      : directory.isPending ? <SlackListSkeleton label={`Loading Slack ${entries}`}/>
        : <Button size="sm" className="justify-self-start" onClick={picker.retry}>Retry loading {entries}</Button>}
    {isChannel && <p className="wfSlackHint">Missing a channel? In Slack, run <Code>/invite</Code> there and pick the bot you connected to Reno, then refresh.</p>}
  </div>;
}
