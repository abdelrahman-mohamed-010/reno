import { useState } from 'react';
import { useAction } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import type { Snapshot } from '@reno/core';
import { api } from '@/lib/convex';
import { collectorBin, collectorTarball } from '@/lib/collector';
import { readableError, type Toast } from '@/lib/feedback';

export function useCollectorSetup(snapshot: Snapshot, siteUrl: string, toast: Toast) {
  const pair = useAction(api.capture.ingest.pairCode);
  const [showSetup, setShowSetup] = useState(false);
  const devices = snapshot.machines.filter((machine) => !machine.revokedAt);
  const linked = devices.length > 0;
  const activeDeviceIds = new Set(devices.map(({ id }) => id));
  const folderLinked = snapshot.folders.some((folder) => activeDeviceIds.has(folder.machineId) && folder.status === 'linked');
  const folderPending = snapshot.folders.some((folder) => activeDeviceIds.has(folder.machineId) && folder.status === 'pending');
  const folderHint = folderLinked ? 'Reno records activity when Claude Code or Cursor runs in a linked folder.'
    : folderPending ? 'Start or resume Claude Code or Cursor in the linked folder to confirm it.'
    : linked ? 'Choose a linked device and add a folder for this workspace.'
    : 'Once a device is linked, add a folder for this workspace.';
  const request = useMutation({
    mutationFn: async () => {
      const code = await pair({});
      const packageUrl = new URL(collectorTarball, window.location.origin);
      return `npx --yes --package=${packageUrl.href} ${collectorBin} init --url ${siteUrl} --code ${code}`;
    },
    onSuccess: (command) => {
      try { void navigator.clipboard.writeText(command).then(() => toast('Setup command copied'), () => toast('Copy the setup command shown below.')); }
      catch { toast('Copy the setup command shown below.'); }
    },
    onError: (error) => toast(readableError(error)),
  });
  return { devices, linked, folderLinked, folderPending, folderHint, command: request.data, busy: request.isPending,
    link: () => request.mutate(), showSetup, toggleSetup: () => { request.reset(); setShowSetup((current) => !current); } };
}
