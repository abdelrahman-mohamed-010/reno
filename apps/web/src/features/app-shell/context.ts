import { createContext, use } from 'react';

export const ShellContext = createContext<{
  openNavigation: () => void;
  showDetail: () => void;
  closeDetail: () => void;
} | null>(null);

export function useShell() {
  const value = use(ShellContext);
  if (!value) throw new Error('The workspace shell is unavailable.');
  return value;
}
