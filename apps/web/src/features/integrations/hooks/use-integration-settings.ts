import { useState, useTransition, type FormEvent } from 'react';
import { useAction, useMutation } from 'convex/react';
import { useMutation as useRequest } from '@tanstack/react-query';
import { providerNames, type Provider, type SentryConnection } from '@reno/core';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import type { WorkspacePageProps } from '@/lib/workspace';

export function useIntegrationSettings({ snapshot, toast, workspaceId }: WorkspacePageProps) {
  const [selected, setSelected] = useState<Provider | null>(null);
  const [region, setRegion] = useState<SentryConnection['region']>('us');
  const [connecting, run] = useTransition();
  const connect = useAction(api.integrations.connections.connect);
  const disconnect = useMutation(api.integrations.connections.disconnect);
  const connection = snapshot.integrations.find((item) => item.provider === selected);
  const disconnectRequest = useRequest({
    mutationFn: (provider: Provider) => disconnect({ provider, workspaceId }),
    onSuccess: (_, provider) => { toast(`${providerNames[provider]} disconnected`); setSelected(null); },
    onError: (error) => toast(readableError(error)),
  });
  const pending = connecting || disconnectRequest.isPending;

  function select(provider: Provider) {
    setSelected(provider);
    if (provider === 'sentry') setRegion(snapshot.integrations.find((item) => item.provider === provider)?.sentry?.region ?? 'us');
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || pending) return;
    const fields = new FormData(event.currentTarget);
    const value = (name: string) => String(fields.get(name) ?? '');
    const sentry = selected === 'sentry' ? { organization: value('organization'), region } : undefined;
    run(async () => {
      try {
        await connect({ provider: selected, token: value('token'), project: value('project'), team: value('team'), sentry, workspaceId });
        toast(`${providerNames[selected]} connected`);
        setSelected(null);
      } catch (error) { toast(readableError(error)); }
    });
  }
  function remove() {
    if (selected && !pending) disconnectRequest.mutate(selected);
  }
  return { selected, connection, region, select, pending, connecting, submit, remove,
    close: () => { if (!pending) setSelected(null); }, setRegion: (value: string) => setRegion(value === 'de' ? 'de' : 'us') };
}
