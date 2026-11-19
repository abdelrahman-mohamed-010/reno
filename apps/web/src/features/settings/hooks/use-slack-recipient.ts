import { useMemo, useRef, useState } from 'react';
import { useAction } from 'convex/react';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import type { SlackDestination } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError, type Toast } from '@/lib/feedback';

type Kind = SlackDestination['kind'];
type Option = { id: string; name: string; detail?: string };
type Page = { options: Option[]; nextCursor: string; me?: Option };

export function useSlackRecipient({ workspaceId, destination, toast, onClose }: {
  workspaceId?: Id<'workspaces'>; destination?: SlackDestination; toast: Toast; onClose: () => void;
}) {
  const getMembers = useAction(api.integrations.slackDirectory.members);
  const getChannels = useAction(api.integrations.slackDirectory.channels);
  const selectRecipient = useAction(api.integrations.slackDirectory.selectRecipient);
  const selectChannel = useAction(api.integrations.slackDirectory.selectChannel);
  const [kind, setKind] = useState<Kind>(destination?.kind ?? 'dm');
  const [filter, setFilter] = useState('');
  const filterInput = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<Option>();
  const directory = useInfiniteQuery({
    queryKey: ['slack-directory', workspaceId ?? 'personal', kind],
    queryFn: async ({ pageParam }): Promise<Page> => {
      if (kind === 'channel') {
        const { channels, nextCursor } = await getChannels({ workspaceId, cursor: pageParam });
        return {
          options: channels.map(({ id, name, private: privateChannel }) => ({
            id, name: `#${name}`, detail: privateChannel ? 'Private' : undefined,
          })),
          nextCursor,
        };
      }
      const { members, nextCursor, me } = await getMembers({ workspaceId, cursor: pageParam });
      return { options: members.map(({ id, name, handle }) => ({ id, name, detail: handle && handle !== name ? `@${handle}` : undefined })),
        nextCursor, me };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor || undefined,
    gcTime: 0,
  });
  const save = useMutation({
    mutationFn: (target: SlackDestination | null) => target?.kind === 'channel'
      ? selectChannel({ workspaceId, channelId: target.id })
      : selectRecipient({ workspaceId, memberId: target?.id ?? '' }),
    onSuccess: (_, target) => { toast(target ? 'Slack destination saved' : 'Slack destination cleared'); onClose(); },
  });
  const pages = directory.data?.pages;
  const options = useMemo(() => {
    const entries = new Map(pages?.flatMap((page) => page.options.map((option) => [option.id, option] as const)));
    return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [pages]);
  const search = filter.trim().toLocaleLowerCase();
  const error = save.error ?? directory.error;

  function changeKind(value: string) {
    if (save.isPending || (value !== 'dm' && value !== 'channel') || value === kind) return;
    setKind(value);
    setFilter('');
    setSelected(undefined);
    save.reset();
  }
  return {
    kind, changeKind, directory, filter, setFilter, filterInput, selected, setSelected,
    clearFilter: () => { setFilter(''); filterInput.current?.focus(); },
    me: pages?.find((page) => page.me)?.me,
    visible: options.filter(({ name, detail }) => `${name} ${detail ?? ''}`.toLocaleLowerCase().includes(search)),
    error: error ? readableError(error) : undefined,
    saving: save.isPending,
    submit: () => { if (selected && !save.isPending) save.mutate({ kind, id: selected.id }); },
    clear: () => { if (!save.isPending) save.mutate(null); },
    close: () => { if (!save.isPending) onClose(); },
    loadMore: () => { save.reset(); void directory.fetchNextPage({ cancelRefetch: false }); },
    retry: () => { save.reset(); void directory.refetch(); },
  };
}
