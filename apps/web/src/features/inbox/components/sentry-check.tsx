import { Link } from 'react-router';
import { ActivitySection, Button, DataList, FormError } from '@reno/ui';
import type { Action } from '@reno/core';
import type { Id } from '@/lib/convex';
import { useSentryCheck } from '../hooks/use-source-checks';

export function SentryCheck({ item, workspaceId, connected }: { item: Action; workspaceId?: Id<'workspaces'>; connected: boolean }) {
  const { findings, isPending, runCheck, hasIssue, label, error, connectHref } = useSentryCheck(item, workspaceId);

  return <ActivitySection title="Sentry check">
    {findings && <DataList aria-live="polite" items={findings}/>}
    <div className="mt-(--space-2) flex flex-wrap items-center gap-2">
      {!hasIssue ? <p className="text-ink-3">The tool didn’t return a Sentry issue ID.</p>
        : connected ? <Button size="sm" disabled={isPending} onClick={runCheck}>{label}</Button>
          : <Button asChild size="sm"><Link to={connectHref}>Connect Sentry</Link></Button>}
    </div>
    <FormError className="mt-2">{error}</FormError>
  </ActivitySection>;
}
