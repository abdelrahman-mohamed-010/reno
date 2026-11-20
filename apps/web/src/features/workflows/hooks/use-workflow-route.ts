import { useLocation, useParams } from 'react-router';
import type { Id } from '@/lib/convex';
import { workflowRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';

/** Which workflow and tab the page shows, from the address: /workflows/:id, /workflows/:id/runs or /workflows/:id/runs/:runId. */
export function useWorkflowPageRoute() {
  const { workflowId = '', runId } = useParams();
  const { pathname } = useLocation();
  const { workspaceId } = useWorkspace();
  const tab: 'editor' | 'runs' = pathname.endsWith('/runs') || Boolean(runId) ? 'runs' : 'editor';
  return {
    id: workflowId as Id<'workflows'>, tab, runId,
    links: {
      list: workspaceHref(workflowRoutes.list, workspaceId),
      editor: workspaceHref(workflowRoutes.editor(workflowId), workspaceId),
      runs: workspaceHref(workflowRoutes.runs(workflowId), workspaceId),
    },
  };
}
