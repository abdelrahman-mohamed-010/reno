// Placeholders while an item and its claims load: the shapes of the card that's coming, softly pulsing.
import { LoadingRegion, Skeleton } from '@reno/ui';

/** An activity card: who did it and where, the message, and its facts. */
export function ActivitySkeleton() {
  return <LoadingRegion label="Loading activity" className="reviewCard grid w-full gap-(--space-6) p-(--space-8) motion-safe:animate-pulse">
    <div className="flex items-center gap-(--space-4)">
      <Skeleton className="size-9 shrink-0 rounded-full"/>
      <div className="grid flex-1 gap-(--space-2)"><Skeleton className="h-4 w-64 max-w-full"/><Skeleton className="h-3 w-40"/></div>
    </div>
    <div className="grid gap-(--space-3) rounded-(--radius-card) border border-line p-(--space-6)">
      <Skeleton className="h-3 w-full"/><Skeleton className="h-3 w-11/12"/><Skeleton className="h-3 w-3/5"/>
    </div>
    <div className="flex gap-(--space-3)"><Skeleton className="h-6 w-28 rounded-full"/><Skeleton className="h-6 w-24 rounded-full"/></div>
  </LoadingRegion>;
}

/** Claims being loaded: rows like the claim list. */
export function ClaimsSkeleton() {
  return <LoadingRegion label="Loading claims" className="grid overflow-hidden rounded-(--radius-card) border border-line motion-safe:animate-pulse">
    {['w-3/5', 'w-2/5'].map((width) => <div key={width} className="flex items-center gap-(--space-4) border-b border-line-2 px-(--space-5) py-(--space-4) last:border-b-0">
      <Skeleton className="h-5 w-16 shrink-0 rounded-full"/><Skeleton className={`h-3 ${width}`}/>
    </div>)}
  </LoadingRegion>;
}
