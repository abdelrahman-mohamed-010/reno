import { useMutation, useQuery } from 'convex/react';
import { claimMode, type ClaimAudience } from '@reno/core';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import type { WorkspacePageProps } from '@/lib/workspace';

export function useClaimRules({ snapshot, workspaceId, toast }: WorkspacePageProps) {
  const config = useQuery(api.workspace.config);
  const updateSettings = useMutation(api.workspace.updateSettings);
  const updateRule = useMutation(api.workspace.updateClaimRule);
  const { settings } = snapshot;
  const save = (value: { claimChecks?: boolean; urgentDuringQuiet?: boolean }, message: string) =>
    void updateSettings({ value, workspaceId }).then(() => toast(message), (error) => toast(readableError(error)));
  return {
    available: config?.claimChecks ?? false,
    enabled: Boolean(settings.claimChecks),
    urgent: settings.urgentDuringQuiet !== false,
    mode: (audience: ClaimAudience) => settings.claimChecks ? claimMode(settings, audience) : settings.claimRules?.[audience] ?? 'record',
    setEnabled: (claimChecks: boolean) => save({ claimChecks }, claimChecks ? 'AI claim checks on' : 'AI claim checks off'),
    setUrgent: (urgentDuringQuiet: boolean) => save({ urgentDuringQuiet }, 'Urgent alerts saved'),
    setMode: (audience: ClaimAudience, mode: string) => {
      if (mode === 'skip' || mode === 'record' || mode === 'attention') {
        void updateRule({ workspaceId, audience, mode }).catch((error) => toast(readableError(error)));
      }
    },
  };
}
