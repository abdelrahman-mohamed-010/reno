import { useRef, useState } from 'react';
import { useAuthActions } from '@convex-dev/auth/react';
import { useMutation } from 'convex/react';
import type { Snapshot } from '@reno/core';
import { useCommandOverlay } from '@/lib/commands';
import { api } from '@/lib/convex';
import { readableError, type Toast } from '@/lib/feedback';

export function useAccountMenu(user: Snapshot['user'], toast: Toast) {
  const { signOut } = useAuthActions();
  const remove = useMutation(api.account.data.deleteData);
  const trigger = useRef<HTMLButtonElement>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const name = user?.name && user.name !== 'Reno' ? user.name : user?.login?.split('@')[0] || 'Account';
  const showOverlay = useCommandOverlay((state) => state.show);
  return {
    accountOpen, setAccountOpen, trigger, name, signOut: () => void signOut(),
    showCommands: () => showOverlay('menu'), showShortcuts: () => showOverlay('shortcuts'),
    deleteData: () => void remove({}).then(() => toast('Account data deleted'), (error) => toast(readableError(error))),
  };
}
