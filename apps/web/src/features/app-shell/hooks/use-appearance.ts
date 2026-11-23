import { useEffect, useSyncExternalStore } from 'react';
import { create } from 'zustand';

export type ThemeChoice = 'light' | 'dark' | 'system';
const storageKey = 'reno-theme';
const dark = '(prefers-color-scheme: dark)';

function stored(): ThemeChoice {
  try {
    const value = localStorage.getItem(storageKey);
    return value === 'dark' || value === 'system' ? value : 'light';
  } catch {
    return 'light';
  }
}

/** Light, dark, or following the system, chosen on this device. */
export const useThemeChoice = create<{ choice: ThemeChoice; choose: (choice: ThemeChoice) => void }>((set) => ({
  choice: stored(),
  choose: (choice) => {
    try { localStorage.setItem(storageKey, choice); } catch { /* Private windows can refuse storage; the theme still applies now. */ }
    set({ choice });
  },
}));

const watchSystem = (onChange: () => void) => {
  const media = matchMedia(dark);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
};

export function useAppearance() {
  const { choice, choose } = useThemeChoice();
  const systemDark = useSyncExternalStore(watchSystem, () => matchMedia(dark).matches, () => false);
  const theme = choice === 'system' ? systemDark ? 'dark' : 'light' : choice;
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  return { theme, toggleTheme: () => choose(theme === 'dark' ? 'light' : 'dark') };
}
