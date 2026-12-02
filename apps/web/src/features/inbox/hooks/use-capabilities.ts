import { useQuery } from 'convex/react';
import { capability, capabilitySetup, type Capability, type CapabilityClaim, type CapabilityFix, type CapabilityItem, type CapabilityVerb } from '@reno/core';
import { api } from '@/lib/convex';
import { readerTime } from '@/lib/format';
import { settingsRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';

const fixRoutes: Record<CapabilityFix['href'], string> = {
  integrations: settingsRoutes.integrations, devices: settingsRoutes.devices, claims: settingsRoutes.rules,
};

/** Whether an action can run: `ready` and `probably` go ahead (the action still looks first); the rest say why. */
export const canRun = (can?: Capability) => can?.status === 'ready' || can?.status === 'probably';

/**
 * What this workspace can do with an item, and why not: one rule (`capability` in @reno/core) for the item pane, the U
 * key, the menu and the claims section. Never hides a gap silently; only `none` means there's nothing to show.
 */
export function useCapabilities() {
  const { snapshot, workspaceId } = useWorkspace();
  const config = useQuery(api.system.config.config, {});
  const setup = capabilitySetup(snapshot.integrations, { on: Boolean(snapshot.settings.claimChecks), ai: config?.claimChecks ?? true });
  return {
    of: (item: CapabilityItem, verb: CapabilityVerb, claim?: CapabilityClaim) => capability(item, verb, setup, { time: readerTime(), claim }),
    fixHref: (fix: CapabilityFix) => workspaceHref(fixRoutes[fix.href], workspaceId),
  };
}
