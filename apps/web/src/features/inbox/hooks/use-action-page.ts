import type { MouseEvent } from 'react';
import { useQuery } from 'convex/react';
import { useNavigate, useParams } from 'react-router';
import { api } from '@/lib/convex';
import { sessionUrl, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import { useReviewActions } from './use-review-actions';

export function useActionPage() {
  const { actionId } = useParams();
  const { workspaceId } = useWorkspace();
  const navigate = useNavigate();
  const mark = useReviewActions();
  const record = useQuery(api.inbox.items.item, actionId ? { id: actionId, workspaceId } : 'skip');
  const item = record?.item;
  const href = item ? workspaceHref(sessionUrl(item.sessionId), workspaceId) : undefined;
  return { record, workspaceId, href, loading: Boolean(actionId) && record === undefined,
    goBack: () => { if (href) void navigate(href); },
    review: () => { if (item) void mark([item.id], !item.reviewed); },
    /** Another item of the session, on its own page. */
    openItem: (id: string) => {
      const to = workspaceHref(`/actions/${encodeURIComponent(id)}`, workspaceId);
      return { href: to, onOpen: (event: MouseEvent<HTMLAnchorElement>) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        void navigate(to);
      } };
    },
  };
}
