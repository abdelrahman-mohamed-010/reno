import { useRef, type MouseEvent, type PointerEvent } from 'react';

const lock = 10;
const commit = 84;

/**
 * Swipe a row on a touch screen: right marks it reviewed, left opens it. The row follows the finger, the action
 * underneath shows how far is enough, and letting go short of that puts the row back. Vertical moves still scroll.
 */
export function useRowSwipe({ onRight, onLeft }: { onRight: () => void; onLeft: () => void }) {
  const row = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; dx: number; locked: boolean; id: number }>(undefined);
  const swiped = useRef(false);

  const show = (dx: number) => {
    const element = row.current;
    if (!element) return;
    element.style.setProperty('--swipe', `${dx}px`);
    element.dataset.swipe = dx > 0 ? 'right' : dx < 0 ? 'left' : '';
    element.toggleAttribute('data-armed', Math.abs(dx) >= commit);
  };
  const reset = () => {
    const element = row.current;
    drag.current = undefined;
    if (!element) return;
    element.dataset.settling = '';
    show(0);
    window.setTimeout(() => { delete element.dataset.settling; }, 200);
  };

  return {
    ref: row,
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (event.pointerType !== 'touch') return;
      swiped.current = false;
      drag.current = { x: event.clientX, y: event.clientY, dx: 0, locked: false, id: event.pointerId };
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const current = drag.current;
      if (!current || current.id !== event.pointerId) return;
      const dx = event.clientX - current.x;
      const dy = event.clientY - current.y;
      if (!current.locked) {
        if (Math.abs(dy) > lock && Math.abs(dy) > Math.abs(dx)) { drag.current = undefined; return; }
        if (Math.abs(dx) < lock) return;
        current.locked = true;
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      // Past the commit point the row slows down, so the finger feels the threshold.
      current.dx = Math.abs(dx) <= commit ? dx : Math.sign(dx) * (commit + (Math.abs(dx) - commit) / 2);
      show(current.dx);
    },
    onPointerUp() {
      const current = drag.current;
      if (!current?.locked) { drag.current = undefined; return; }
      swiped.current = true;
      if (Math.abs(current.dx) >= commit) {
        navigator.vibrate?.(8);
        if (current.dx > 0) onRight(); else onLeft();
      }
      reset();
    },
    onPointerCancel: reset,
    /** A swipe that ends over the row isn't also a tap on it. */
    onClickCapture(event: MouseEvent<HTMLDivElement>) {
      if (!swiped.current) return;
      swiped.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
