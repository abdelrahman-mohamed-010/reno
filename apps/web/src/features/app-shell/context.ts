import { createContext, use } from 'react';

export const ShellContext = createContext<{
  openNavigation: () => void;
  showDetail: () => void;
  closeDetail: () => void;
  /** The sidebar is hidden on wide screens, to give the page more room. It comes back on another page. */
  sidebarHidden: boolean;
  toggleSidebar: () => void;
} | null>(null);

export function useShell() {
  const value = use(ShellContext);
  if (!value) throw new Error('The workspace shell is unavailable.');
  return value;
}
