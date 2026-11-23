import { useAuthActions } from '@convex-dev/auth/react';
import type { Snapshot } from '@reno/core';
import { useCommandOverlay } from '@/lib/commands';
import { useAccountPanel } from './use-account-settings';

export function useAccountMenu(user: Snapshot['user']) {
  const { signOut } = useAuthActions();
  const showOverlay = useCommandOverlay((state) => state.show);
  const showAccount = useAccountPanel((state) => state.show);
  return {
    name: user?.name && user.name !== 'Reno' ? user.name : user?.login?.split('@')[0] || 'Account',
    signOut: () => void signOut(),
    openAccount: () => showAccount('profile'),
    showShortcuts: () => showOverlay('shortcuts'),
  };
}
