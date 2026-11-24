import { useCallback, useEffect, useRef, useState } from 'react';
import type { ToastAction } from '@/lib/feedback';

/** The toast at the bottom right. One with a button (Undo) stays longer, so there's time to press it. */
export function useNotice() {
  const [notice, setNotice] = useState<{ text: string; action?: ToastAction }>();
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const dismiss = useCallback(() => { window.clearTimeout(timer.current); setNotice(undefined); }, []);
  const toast = useCallback((text: string, action?: ToastAction) => {
    window.clearTimeout(timer.current);
    setNotice({ text, action });
    timer.current = window.setTimeout(() => setNotice(undefined), action ? 6000 : 2800);
  }, []);
  return { notice, toast, dismiss };
}
