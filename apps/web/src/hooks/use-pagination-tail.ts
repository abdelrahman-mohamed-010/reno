import { useEffect, useRef } from 'react';

export function usePaginationTail(canLoadMore: boolean, loadMore: (size: number) => void, size: number) {
  const marker = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = marker.current;
    if (!canLoadMore || !node || !('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) loadMore(size);
    }, { root: node.parentElement, rootMargin: '0px 0px 140px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [canLoadMore, loadMore, size]);
  return marker;
}
