import { useMutation } from 'convex/react';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { useWorkspace } from '@/lib/workspace';

/** Marks items reviewed (or not). The toast offers Undo; `onUndo` also runs then, such as going back to the item. */
export function useReviewActions() {
  const review = useMutation(api.inbox.items.review);
  const { workspaceId, toast } = useWorkspace();

  async function apply(ids: string[], reviewed: boolean) {
    try {
      for (let i = 0; i < ids.length; i += 200) await review({ ids: ids.slice(i, i + 200), reviewed, workspaceId });
      return true;
    } catch (error) { toast(readableError(error)); return false; }
  }

  return async (ids: string[], reviewed: boolean, onUndo?: () => void) => {
    if (!ids.length || !await apply(ids, reviewed)) return;
    const text = reviewed ? ids.length === 1 ? 'Marked reviewed' : `${ids.length} items marked reviewed` : 'Review mark removed';
    toast(text, { label: 'Undo', run: () => void apply(ids, !reviewed).then((done) => { if (done) { onUndo?.(); toast('Undone'); } }) });
  };
}
