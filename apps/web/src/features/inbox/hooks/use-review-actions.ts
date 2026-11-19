import { useMutation } from 'convex/react';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { useWorkspace } from '@/lib/workspace';

export function useReviewActions() {
  const review = useMutation(api.inbox.items.review);
  const { workspaceId, toast } = useWorkspace();

  return async (ids: string[], reviewed: boolean) => {
    if (!ids.length) return;
    try {
      for (let i = 0; i < ids.length; i += 200) await review({ ids: ids.slice(i, i + 200), reviewed, workspaceId });
    } catch (error) { toast(readableError(error)); return; }
    toast(reviewed ? ids.length === 1 ? 'Marked reviewed' : `${ids.length} items marked reviewed` : 'Review mark removed');
  };
}
