import { useState } from 'react';
import { providerNames, type Action, type Provider } from '@reno/core';
import { settingsRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';

const storageKey = 'reno.hiddenConnectHints';
// What connecting adds, in one line. Only what Reno really does once connected.
const gains: Partial<Record<Provider, string>> = {
  github: 'check claims against GitHub, load exact comments and undo from here',
  linear: 'check claims against Linear, load exact comments and undo from here',
  slack: 'see names instead of IDs and get an alert when a claim doesn’t match',
};

function hidden(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

/** The one-line "Connect GitHub" hint for an item whose service isn't connected, until it's dismissed for that service. */
export function useConnectNudge(item: Action) {
  const { snapshot, workspaceId } = useWorkspace();
  const [dismissed, setDismissed] = useState(hidden);
  const provider = item.app === 'other' || item.app === 'database' || item.app === 'operations' ? undefined : item.app;
  const gain = provider && gains[provider];
  const connected = snapshot.integrations.some((row) => row.provider === provider && row.connected);
  if (!provider || !gain || connected || dismissed.includes(provider)) return undefined;
  return {
    provider, name: providerNames[provider], gain, href: workspaceHref(settingsRoutes.integrations, workspaceId),
    dismiss() {
      const next = [...dismissed, provider];
      setDismissed(next);
      try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Private windows can refuse storage; it's hidden until reload. */ }
    },
  };
}
