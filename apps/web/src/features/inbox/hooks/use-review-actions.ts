import { useEffect, useRef } from 'react';
import { useMutation } from 'convex/react';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { useWorkspace } from '@/lib/workspace';

/**
 * Marks an item reviewed once it has been open for a moment, the way opening an email marks it read. Quiet: no toast,
 * since it happens on every item you look at. Skimming past with J and K doesn't count, and unmarking an item while it's
 * open isn't undone by this.
 */
export function useMarkOnView(item?: { id: string; reviewed?: boolean }, delay = 1500) {
  const review = useMutation(api.inbox.items.review);
  const { workspaceId } = useWorkspace();
  const reviewed = useRef(item?.reviewed);
  reviewed.current = item?.reviewed;
  const id = item?.id;
  useEffect(() => {
    if (!id || reviewed.current) return;
    const timer = setTimeout(() => {
      if (!reviewed.current) void review({ ids: [id], reviewed: true, workspaceId }).catch(() => undefined);
    }, delay);
    return () => clearTimeout(timer);
  }, [id, delay, review, workspaceId]);
}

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
