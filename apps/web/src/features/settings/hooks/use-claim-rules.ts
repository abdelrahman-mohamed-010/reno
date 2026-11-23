import { useMutation, useQuery } from 'convex/react';
import { claimMode } from '@reno/core';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import type { WorkspacePageProps } from '@/lib/workspace';

export function useClaimRules({ snapshot, workspaceId, toast }: WorkspacePageProps) {
  const ai = useQuery(api.system.config.ai);
  const updateSettings = useMutation(api.workspaces.settings.update);
  const updateRule = useMutation(api.workspaces.settings.updateClaimRule);
  const { settings } = snapshot;
  const save = (value: { claimChecks?: boolean }, message: string) =>
    void updateSettings({ value, workspaceId }).then(() => toast(message), (error) => toast(readableError(error)));
  return {
    available: Boolean(ai?.claims),
    /** Which AI reads the messages, such as "Anthropic (claude-haiku-5-5)". */
    model: ai?.claims ?? undefined,
    problem: ai?.problem ?? undefined,
    enabled: Boolean(settings.claimChecks),
    mode: claimMode({ ...settings, claimChecks: true }),
    setEnabled: (claimChecks: boolean) => save({ claimChecks }, claimChecks ? 'Claim checks on' : 'Claim checks off'),
    setMode: (mode: string) => {
      if (mode === 'skip' || mode === 'record' || mode === 'attention') {
        void updateRule({ workspaceId, mode }).catch((error) => toast(readableError(error)));
      }
    },
  };
}
