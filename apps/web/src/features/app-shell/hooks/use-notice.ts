import { useCallback, useEffect, useRef, useState } from 'react';
import type { ToastAction } from '@/lib/feedback';

/**
 * The toast at the bottom right. One with a button (Undo) stays longer, so there's time to press it, and any toast
 * stays while it's hovered or focused.
 */
export function useNotice() {
  const [notice, setNotice] = useState<{ text: string; action?: ToastAction }>();
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const leaveIn = useCallback((wait: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setNotice(undefined), wait);
  }, []);
  const dismiss = useCallback(() => { window.clearTimeout(timer.current); setNotice(undefined); }, []);
  const toast = useCallback((text: string, action?: ToastAction) => {
    setNotice({ text, action });
    leaveIn(action ? 6000 : 2800);
  }, [leaveIn]);
  const hold = useCallback(() => window.clearTimeout(timer.current), []);
  const release = useCallback(() => leaveIn(2000), [leaveIn]);
  return { notice, toast, dismiss, hold, release };
}
