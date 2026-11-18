import { createContext, use } from 'react';
import type { Snapshot, WorkspaceOption } from '@reno/core';
import type { Id } from './convex';
import type { Toast } from './feedback';

export type WorkspacePageProps = {
  snapshot: Snapshot; workspaceId?: Id<'workspaces'>; workspaceName: string; toast: Toast;
};

export const WorkspaceContext = createContext<(WorkspacePageProps & { workspace: WorkspaceOption; siteUrl: string }) | null>(null);

export function useWorkspace() {
  const value = use(WorkspaceContext);
  if (!value) throw new Error('The workspace context is unavailable.');
  return value;
}
