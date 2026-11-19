import { useEffect } from 'react';
import { useAuthActions } from '@convex-dev/auth/react';
import { useConvexAuth, useQuery } from 'convex/react';
import { api, type Id } from '@/lib/convex';

export function useWorkspaceAccess(workspace: string) {
  const config = useQuery(api.system.config.config);
  const { isLoading, isAuthenticated } = useConvexAuth();
  const { signOut } = useAuthActions();
  const workspaces = useQuery(api.workspaces.manage.list, isAuthenticated ? {} : 'skip');
  const active = workspaces?.find(({ id }) => id === workspace);
  const workspaceId = active && active.id !== 'personal' ? active.id as Id<'workspaces'> : undefined;
  const snapshot = useQuery(api.workspaces.manage.snapshot, isAuthenticated && active ? { workspaceId, overviewOnly: true } : 'skip');
  useEffect(() => { if (isAuthenticated && snapshot === null) void signOut(); }, [isAuthenticated, snapshot, signOut]);
  return { isLoading, isAuthenticated, config, workspaces, active, workspaceId, snapshot };
}
