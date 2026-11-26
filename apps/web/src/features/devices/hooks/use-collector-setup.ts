import { useState } from 'react';
import { useAction } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import { agentNames, agents, collectorOutdated, collectorVersion, type Agent, type Snapshot } from '@reno/core';
import { api } from '@/lib/convex';
import { collectorBin, collectorTarball } from '@/lib/collector';
import { readableError, type Toast } from '@/lib/feedback';
import { whenOf } from '@/lib/format';

/**
 * How an agent stands, for "Check that it works": recording (it acted recently), waiting (set up, nothing yet),
 * missing (no linked device set it up), or unknown (no device has reported which agents it set up).
 */
export type AgentState = 'recording' | 'waiting' | 'missing' | 'unknown';

/** What to do next for an agent that hasn't recorded anything yet. Codex CLI runs a new hook only once you approve it. */
const nextStep: Record<Agent, string> = {
  claude: 'Start or resume Claude Code in a linked folder.',
  cursor: 'Use Cursor’s agent in a linked folder.',
  codex: 'Approve Reno’s hooks once: run /hooks in Codex CLI. Then use it in a linked folder.',
};

export function useCollectorSetup(snapshot: Snapshot, siteUrl: string, toast: Toast) {
  const pair = useAction(api.capture.ingest.pairCode);
  const [showSetup, setShowSetup] = useState(false);
  const devices = snapshot.machines.filter((machine) => !machine.revokedAt);
  const linked = devices.length > 0;
  const activeDeviceIds = new Set(devices.map(({ id }) => id));
  const folders = snapshot.folders.filter((folder) => activeDeviceIds.has(folder.machineId));
  const folderLinked = folders.some((folder) => folder.status === 'linked');
  const folderPending = folders.some((folder) => folder.status === 'pending');
  const folderHint = folderLinked ? 'Reno records what your agents do in these folders and their subfolders.'
    : folderPending ? 'Start or resume an agent in the folder to confirm it.'
    : linked ? 'Add the project folder where your agents work. Linking a parent folder covers its subfolders.'
    : 'Once a device is linked, add the project folder where your agents work.';

  // Each device: which agents its collector set up, and whether that collector is older than this Reno's.
  const deviceRows = devices.map(({ id, label, collector }) => ({
    id, label, agents: collector?.agents.map((agent) => agentNames[agent]) ?? [],
    reported: Boolean(collector), outdated: collectorOutdated(collector?.version), version: collector?.version,
  }));
  const reports = devices.flatMap(({ collector }) => collector ? [collector] : []);
  const setUp = new Set(reports.flatMap((report) => report.agents));
  const recent = snapshot.activity?.agents ?? {};
  const agentRows = agents.map((agent) => {
    const last = recent[agent];
    const state: AgentState = last ? 'recording' : !reports.length ? 'unknown' : setUp.has(agent) ? 'waiting' : 'missing';
    return {
      agent, name: agentNames[agent], state,
      status: state === 'recording' ? `Last action ${whenOf(last!)}` : state === 'missing' ? 'Not set up on your devices'
        : linked ? 'Waiting for its first action' : 'Not linked yet',
      hint: state === 'recording' ? undefined : state === 'missing' ? `Install ${agentNames[agent]} on a device, then run the setup command there again.`
        : linked ? nextStep[agent] : undefined,
    };
  });
  const recording = agentRows.some(({ state }) => state === 'recording');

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
  return { devices, deviceRows, linked, folders, folderLinked, folderPending, folderHint, agentRows, recording, collectorVersion,
    outdated: deviceRows.some(({ outdated }) => outdated),
    command: request.data, busy: request.isPending,
    link: () => request.mutate(), showSetup, toggleSetup: () => { request.reset(); setShowSetup((current) => !current); } };
}
