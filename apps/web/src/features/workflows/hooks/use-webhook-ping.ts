import { useCallback, useState } from 'react';
import { useAction } from 'convex/react';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';

export type WebhookPingStatus = {
  ok: boolean;
  status?: number;
  latencyMs: number;
  error?: string;
  signed: boolean;
};

/** Sends a signed test event to the webhook URL in the step’s settings, and keeps how it went. */
export function useWebhookPing(workspaceId?: Id<'workspaces'>) {
  const send = useAction(api.workflows.test.pingWebhook);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<WebhookPingStatus | null>(null);

  const ping = useCallback(async (url: string, signingSecret?: string) => {
    setBusy(true);
    setResult(null);
    try {
      const response = await send({ workspaceId, url, signingSecret: signingSecret || undefined });
      setResult(response);
    } catch (error) {
      setResult({ ok: false, latencyMs: 0, signed: Boolean(signingSecret?.trim()), error: readableError(error) });
    } finally {
      setBusy(false);
    }
  }, [send, workspaceId]);

  const reset = useCallback(() => setResult(null), []);

  return { ping, busy, result, reset };
}
