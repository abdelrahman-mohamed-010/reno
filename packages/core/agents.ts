/**
 * The coding agents Reno records, and the collector that records them. Claude Code is the default: an action without
 * an `agent` came from it. The others are marked on each action.
 */
export const agents = ['claude', 'cursor', 'codex'] as const;
export type Agent = typeof agents[number];
/** The agents an action can name. Claude Code is left out: it's what an action without one means. */
export const markedAgents = ['cursor', 'codex'] as const;
export type MarkedAgent = typeof markedAgents[number];

// Codex CLI, by name: the Codex desktop app is a different product, and Reno is tested with the CLI.
export const agentNames: Record<Agent, string> = { claude: 'Claude Code', cursor: 'Cursor', codex: 'Codex CLI' };

/**
 * The collector this version of Reno ships (packages/cli). Its package.json must say the same; a test checks. Linked
 * devices report theirs, so Reno can say when one needs updating.
 */
export const collectorVersion = '0.9.10';

/** True when a device's collector is older than the one Reno ships. Unknown versions (older collectors) count as older. */
export function collectorOutdated(version?: string) {
  if (!version) return true;
  const parts = (value: string) => value.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const [have, want] = [parts(version), parts(collectorVersion)];
  for (let index = 0; index < 3; index += 1) {
    if ((have[index] ?? 0) !== (want[index] ?? 0)) return (have[index] ?? 0) < (want[index] ?? 0);
  }
  return false;
}
