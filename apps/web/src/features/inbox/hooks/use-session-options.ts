import { useState } from 'react';
import { usePaginatedQuery, useQuery } from 'convex/react';
import { api, type Id } from '@/lib/convex';
import { useSearchTerm } from '@/hooks/use-search-term';
import { sessionPageSize } from '../lib/filters';

export function useSessionOptions(workspaceId?: Id<'workspaces'>) {
  const [search, setSearch] = useState('');
  const term = useSearchTerm(search);
  const page = usePaginatedQuery(api.workspace.sessionOptions, { workspaceId, search: term }, { initialNumItems: sessionPageSize });
  return { search, setSearch, term, ...page };
}

export function useFirstSelectedSession(selected: string[], workspaceId?: Id<'workspaces'>) {
  const sessions = useQuery(api.workspace.selectedSessions, selected.length ? { workspaceId, ids: selected } : 'skip');
  return sessions?.find((session) => session.id === selected[0]);
}
