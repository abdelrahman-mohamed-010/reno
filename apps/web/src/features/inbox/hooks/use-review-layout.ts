import { useState } from 'react';
import { flushSync } from 'react-dom';
import { usePanelRef } from 'react-resizable-panels';

export function useReviewLayout() {
  const listPanel = usePanelRef();
  const [expanded, setExpanded] = useState(false);
  return {
    listPanel, expanded,
    resizeList: (size: number) => setExpanded(size === 0),
    toggle: () => {
      const panel = listPanel.current;
      if (!panel) return;
      const togglePanel = () => {
        if (panel.isCollapsed()) panel.expand();
        else panel.collapse();
      };
      if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
        togglePanel();
        return;
      }
      // Capture each settled layout so text only wraps once, at its final width.
      void document.startViewTransition(() => flushSync(togglePanel));
    },
  };
}
