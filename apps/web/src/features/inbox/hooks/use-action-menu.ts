import type { Action } from '@reno/core';
import { workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import type { ActionClaims } from '../lib/claims';
import { reviewPrompt } from '../lib/review-prompt';

export function useActionMenu(item: Action | undefined, claims?: ActionClaims, sourceUrl?: string) {
  const { workspaceId, toast } = useWorkspace();
  const pathname = workspaceHref(`/actions/${encodeURIComponent(item?.id ?? '')}`, workspaceId);
  const reviewUrl = () => new URL(pathname, window.location.origin).href;
  const content = item?.content;

  async function copy(text: string, message: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast(message);
    } catch {
      toast('Reno couldn’t copy to the clipboard.');
    }
  }

  return {
    copyLink: () => void copy(reviewUrl(), 'Review link copied'),
    copyContent: content ? () => void copy(content, 'Captured text copied') : undefined,
    copyPrompt: !item || item.claimCount && claims === undefined ? undefined
      : () => void copy(reviewPrompt({ item, claims, reviewUrl: reviewUrl(), sourceUrl }), 'Prompt copied'),
  };
}
