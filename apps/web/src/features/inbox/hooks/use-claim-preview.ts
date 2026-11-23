import { useState } from 'react';
import { useQuery } from 'convex/react';
import type { Action } from '@reno/core';
import { api } from '@/lib/convex';
import { useWorkspace } from '@/lib/workspace';
import { claimEvidence } from '../lib/row-status';

/** A row's claim evidence, loaded the first time someone points at its claim chip, then kept while the row is shown. */
export function useClaimPreview(item: Action) {
  const { workspaceId } = useWorkspace();
  const [wanted, setWanted] = useState(false);
  const claims = useQuery(api.claims.review.forAction, wanted && item.claimCount ? { workspaceId, actionId: item.id } : 'skip');
  return {
    load: (open: boolean) => { if (open) setWanted(true); },
    evidence: claims && claimEvidence(claims),
  };
}
