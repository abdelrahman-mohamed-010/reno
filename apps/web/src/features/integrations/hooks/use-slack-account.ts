import { useState, useTransition, type FormEvent } from 'react';
import { useAction, useMutation } from 'convex/react';
import { slackHistoryScopes, type Integration } from '@reno/core';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import type { WorkspacePageProps } from '@/lib/workspace';

/** Your own Slack account on the Slack connection: added, replaced or removed, and whether corrections go out as you. */
export function useSlackAccount({ toast, workspaceId }: Pick<WorkspacePageProps, 'toast' | 'workspaceId'>, connection?: Integration) {
  const connect = useAction(api.integrations.connections.connectSlackAccount);
  const remove = useMutation(api.integrations.connections.removeSlackAccount);
  const setCorrections = useMutation(api.integrations.connections.setSlackCorrections);
  const [replacing, setReplacing] = useState(false);
  const [busy, run] = useTransition();
  const account = connection?.slackAccount;
  const editable = account ? Object.entries(slackHistoryScopes).filter(([scope]) => account.scopes.includes(scope)).map(([, kind]) => kind) : [];
  const attempt = (work: () => Promise<unknown>, done: string) => run(async () => {
    try { await work(); toast(done); setReplacing(false); }
    catch (error) { toast(readableError(error)); }
  });
  return {
    account, busy, editable,
    showForm: !account || replacing,
    replace: () => setReplacing(true),
    cancelReplace: () => setReplacing(false),
    submit: (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const token = String(new FormData(event.currentTarget).get('slackUserToken') ?? '');
      attempt(() => connect({ workspaceId, token }), account ? 'Slack account updated' : 'Slack account added');
    },
    remove: () => attempt(() => remove({ workspaceId }), 'Slack account removed'),
    setCorrectionsAsYou: (asYou: boolean) => attempt(() => setCorrections({ workspaceId, asYou }), asYou ? 'Corrections will be posted as you' : 'Corrections will come from the Reno app'),
  };
}
