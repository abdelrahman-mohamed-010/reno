import { Button, LoadingRegion, Skeleton } from '@reno/ui';
import { usePaginationTail } from '@/hooks/use-pagination-tail';

type PageStatus = 'LoadingFirstPage' | 'CanLoadMore' | 'LoadingMore' | 'Exhausted';

function PlaceholderRows({ compact, count }: { compact: boolean; count: number }) {
  return <LoadingRegion label="Loading results" className={compact ? 'p-1' : 'py-(--space-3)'}>
    {Array.from({ length: count }, (_, index) => <div key={index} aria-hidden="true"
      className={`flex items-center gap-2 motion-safe:animate-pulse ${compact ? 'h-10 rounded-(--radius-card) px-2' : 'h-14 border-b border-line-2 px-(--space-8)'}`}>
      <Skeleton className="size-4 shrink-0"/>
      <Skeleton className={`h-2 ${index % 3 === 0 ? 'w-1/2' : 'w-2/5'}`}/>
    </div>)}
  </LoadingRegion>;
}

export function PaginationTail({ status, loadMore, size, compact = false }: {
  status: PageStatus; loadMore: (size: number) => void; size: number; compact?: boolean;
}) {
  const marker = usePaginationTail(status === 'CanLoadMore', loadMore, size);
  if (status === 'LoadingFirstPage' || status === 'LoadingMore') {
    return <PlaceholderRows compact={compact} count={status === 'LoadingMore' ? 2 : compact ? 4 : 6}/>;
  }
  if (status === 'CanLoadMore') {
    return <div ref={marker} className="grid place-items-center p-1"><Button variant="ghost" size="sm" onClick={() => loadMore(size)}>Load more</Button></div>;
  }
  return null;
}
