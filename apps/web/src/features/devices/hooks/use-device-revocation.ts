import { useMutation } from 'convex/react';
import { api, type Id } from '@/lib/convex';
import { readableError, type Toast } from '@/lib/feedback';

export function useDeviceRevocation(toast: Toast) {
  const revoke = useMutation(api.workspace.revokeMachine);
  return (id: string) => void revoke({ id: id as Id<'machines'> })
    .then(() => toast('Machine revoked'), (error) => toast(readableError(error)));
}
