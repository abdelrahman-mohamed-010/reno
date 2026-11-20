import { useState } from 'react';
import { usePanelRef } from 'react-resizable-panels';

/** The action list's panel. Dragging the divider all the way closes the list; the review then fills the space. */
export function useReviewLayout() {
  const listPanel = usePanelRef();
  const [expanded, setExpanded] = useState(false);
  return { listPanel, expanded, resizeList: (size: number) => setExpanded(size === 0) };
}
