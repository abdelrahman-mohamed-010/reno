import type { ReactNode } from 'react';
import { Button, FormError, MessageSkeleton } from '@reno/ui';

/**
 * The message body while Edit opens it: Reno loads the current text in place of the body, at the body's size, and says in
 * the same place, with Cancel, when it couldn't. The card doesn't jump; it then turns into the editor.
 */
export function EditInPlace({ loading, error, onCancel, children }: { loading: boolean; error?: string; onCancel: () => void; children: ReactNode }) {
  const covered = loading || Boolean(error);
  return <div className="grid *:[grid-area:1/1]" aria-busy={loading || undefined}>
    <div className={covered ? 'invisible' : undefined} aria-hidden={covered || undefined}>{children}</div>
    {loading && <MessageSkeleton label="Loading the current text"/>}
    {error && <div className="grid content-start justify-items-start gap-(--space-4) px-(--space-6) py-(--space-5)">
      <FormError>{error}</FormError>
      <Button size="sm" onClick={onCancel}>Cancel</Button>
    </div>}
  </div>;
}
