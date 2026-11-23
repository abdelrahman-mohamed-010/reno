import { useEffect } from 'react';
import { isOverlayTarget, isTextEntry } from '@/lib/shortcuts';

export function useInboxShortcuts({ move, review, open, note }: { move: (amount: number) => void; review: () => void; open: () => void; note: () => void }) {
  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (isOverlayTarget(event) || isTextEntry(event) || event.metaKey || event.ctrlKey || event.altKey) return;
      const { key, target } = event;
      if (!['j', 'k', 'e', 'n', 'Enter'].includes(key)) return;
      if (key === 'Enter' && target instanceof Element && target.closest('button, a')) return;
      event.preventDefault();
      if (key === 'j' || key === 'k') move(key === 'j' ? 1 : -1);
      if (key === 'e') review();
      if (key === 'n') note();
      if (key === 'Enter') open();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [move, review, open, note]);
}
