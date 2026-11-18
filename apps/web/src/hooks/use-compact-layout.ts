import { useSyncExternalStore } from 'react';

const compactQuery = '(max-width: 740px)';
function watchWidth(onChange: () => void) {
  const media = window.matchMedia(compactQuery);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}
export function useCompactLayout() {
  return useSyncExternalStore(watchWidth, () => window.matchMedia(compactQuery).matches, () => false);
}
