import { useEffect, useMemo, useRef, useState } from 'react';
import { useAction } from 'convex/react';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { SlackTarget } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import type { FormContext } from '../nodes/types';

type Kind = SlackTarget['kind'];
type Option = { id: string; name: string; detail?: string };
type Page = { options: Option[]; nextCursor: string; me?: Option; team?: string };

/** The "Send to" field: whether Slack is connected, and whether its picker (a popover) is open. */
export function useSlackTargetField(context: FormContext) {
  const [isOpen, setOpen] = useState(false);
  return { connected: context.connected.has('slack'), isOpen, setOpen, close: () => setOpen(false) };
}

/**
 * Lists the Slack members and channels the connection can reach, and picks one. Nothing is saved until the step is.
 * With `only`, it lists just that kind, and `chosen` marks several picks, for a rule that checks Slack channels or people.
 */
export function useSlackTargetPicker({ workspaceId, value, onPick, only, chosen }: {
  workspaceId?: Id<'workspaces'>; value: SlackTarget | null; onPick: (target: SlackTarget) => void; only?: Kind; chosen?: string[];
}) {
  const getMembers = useAction(api.integrations.slackDirectory.members);
  const getChannels = useAction(api.integrations.slackDirectory.channels);
  const [kind, setKind] = useState<Kind>(only ?? value?.kind ?? 'dm');
  const [filter, setFilter] = useState('');
  const filterInput = useRef<HTMLInputElement>(null);
  // What's already chosen, marked in the list.
  const selected = new Set(chosen ?? (value && value.kind === kind ? [value.id] : []));
  // Typing to search is the first thing to do when the picker opens.
  useEffect(() => { filterInput.current?.focus(); }, []);
  const directory = useInfiniteQuery({
    queryKey: ['slack-directory', workspaceId ?? 'personal', kind],
    queryFn: async ({ pageParam }): Promise<Page> => {
      if (kind === 'channel') {
        const { channels, nextCursor, team } = await getChannels({ workspaceId, cursor: pageParam });
        return { options: channels.map(({ id, name, private: hidden }) => ({ id, name: `#${name}`, detail: hidden ? 'Private' : undefined })), nextCursor, team };
      }
      const { members, nextCursor, me, team } = await getMembers({ workspaceId, cursor: pageParam });
      return { options: members.map(({ id, name, handle }) => ({ id, name, detail: handle && handle !== name ? `@${handle}` : undefined })), nextCursor, me, team };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor || undefined,
    gcTime: 0,
  });
  const pages = directory.data?.pages;
  const options = useMemo(() => {
    const entries = new Map(pages?.flatMap((page) => page.options.map((option) => [option.id, option] as const)));
    return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [pages]);
  const search = filter.trim().toLocaleLowerCase();
  const team = pages?.find((page) => page.team)?.team;
  return {
    kind, filter, setFilter, filterInput, selected, directory,
    me: pages?.find((page) => page.me)?.me,
    visible: options.filter(({ name, detail }) => `${name} ${detail ?? ''}`.toLocaleLowerCase().includes(search)),
    error: directory.error ? readableError(directory.error) : undefined,
    changeKind(next: string) {
      if ((next !== 'dm' && next !== 'channel') || next === kind || only) return;
      setKind(next);
      setFilter('');
      filterInput.current?.focus();
    },
    clearFilter: () => { setFilter(''); filterInput.current?.focus(); },
    /** Picking a member or channel applies it right away. */
    pick: (option: Option) => onPick({ kind, id: option.id, name: option.name, ...(team && { team }) }),
    loadMore: () => void directory.fetchNextPage({ cancelRefetch: false }),
    retry: () => void directory.refetch(),
  };
}
