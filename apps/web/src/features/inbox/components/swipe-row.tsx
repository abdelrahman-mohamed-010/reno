import type { ReactNode } from 'react';
import { Icon } from '@reno/ui';
import { useRowSwipe } from '../hooks/use-row-swipe';

/** On a phone: swipe a row right to mark it reviewed (or unmark it), left to open it. Taps still open it as before. */
export function SwipeRow({ reviewed, onReview, onOpen, children }: { reviewed: boolean; onReview: () => void; onOpen: () => void; children: ReactNode }) {
  const { ref, ...handlers } = useRowSwipe({ onRight: onReview, onLeft: onOpen });
  return <div ref={ref} className="swipeRow" {...handlers}>
    <div className="swipeUnder" aria-hidden="true">
      <span className="swipeReview"><Icon name={reviewed ? 'undo' : 'checks'} size={18}/>{reviewed ? 'Unmark' : 'Reviewed'}</span>
      <span className="swipeOpen">Open<Icon name="right" size={18}/></span>
    </div>
    {children}
  </div>;
}
