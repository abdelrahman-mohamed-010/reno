import { useMutation, useQuery } from 'convex/react';
import { claimMode } from '@reno/core';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import type { WorkspacePageProps } from '@/lib/workspace';

export function useClaimRules({ snapshot, workspaceId, toast }: WorkspacePageProps) {
  const config = useQuery(api.system.config.config);
  const updateSettings = useMutation(api.workspaces.settings.update);
  const updateRule = useMutation(api.workspaces.settings.updateClaimRule);
  const { settings } = snapshot;
  const save = (value: { claimChecks?: boolean; urgentDuringQuiet?: boolean }, message: string) =>
    void updateSettings({ value, workspaceId }).then(() => toast(message), (error) => toast(readableError(error)));
  return {
    available: config?.claimChecks ?? false,
    enabled: Boolean(settings.claimChecks),
    urgent: settings.urgentDuringQuiet !== false,
    mode: claimMode({ ...settings, claimChecks: true }),
    setEnabled: (claimChecks: boolean) => save({ claimChecks }, claimChecks ? 'Claim checks on' : 'Claim checks off'),
    setUrgent: (urgentDuringQuiet: boolean) => save({ urgentDuringQuiet }, 'Urgent alerts saved'),
    setMode: (mode: string) => {
      if (mode === 'skip' || mode === 'record' || mode === 'attention') {
        void updateRule({ workspaceId, mode }).catch((error) => toast(readableError(error)));
      }
    },
  };
}
