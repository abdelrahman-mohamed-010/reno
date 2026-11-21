import { Link } from 'react-router';
import { ActivitySection, Button, Icon, Logo } from '@reno/ui';
import { providerNames, type Action, type Provider } from '@reno/core';
import { settingsRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';

// Only what Reno actually does once connected. No promises the product doesn't keep. Sentry isn't listed: its
// own check section already asks to connect. The button says "Open Integrations" so it never repeats a section's own button.
const unlocks: Partial<Record<Provider, string[]>> = {
  github: [
    'Check what the agent says about pull requests, CI and reviews against GitHub itself',
    'Undo in one click: delete the agent’s comments or close a pull request it opened',
    'Load the exact comment the agent posted, even when only a link was captured',
  ],
  linear: [
    'Check what the agent says about issues against Linear itself',
    'Undo in one click: delete the agent’s comments or a ticket it created',
    'Load the exact comment the agent posted',
  ],
  slack: [
    'See channel and people names instead of IDs like C0ACMEENG01',
    'Get an alert in Slack the moment a claim the agent made isn’t true',
    'Delete or fix the agent’s messages from here, once you also add your own Slack account',
  ],
};

export function ConnectNudge({ item }: { item: Action }) {
  const { snapshot, workspaceId } = useWorkspace();
  const provider = item.app === 'other' || item.app === 'database' ? undefined : item.app;
  const list = provider && unlocks[provider];
  if (!provider || !list || snapshot.integrations.some((row) => row.provider === provider && row.connected)) return null;
  const name = providerNames[provider];
  return <ActivitySection title={`You’re seeing part of the picture`}>
    <div className="grid gap-3 rounded-(--radius-frame) border border-line bg-panel-2 p-4">
      <p className="flex items-center gap-2 font-medium"><Logo name={provider} size={16}/>Connect {name} to see what this action really did</p>
      <ul className="grid gap-1.5 text-ink-2">
        {list.map((line) => <li key={line} className="flex items-start gap-2"><span className="mt-0.5 shrink-0 text-ok" aria-hidden><Icon name="check" size={14}/></span>{line}</li>)}
      </ul>
      <p className="text-ink-3">Read-only checks use the connection you give Reno. Nothing is posted or deleted without your click.</p>
      <div><Button asChild size="sm" variant="primary"><Link to={workspaceHref(settingsRoutes.integrations, workspaceId)}>Open Integrations</Link></Button></div>
    </div>
  </ActivitySection>;
}
