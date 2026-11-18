import { useEffect, useState } from 'react';

export function useAppearance() {
  const [theme, setTheme] = useState(() => localStorage.getItem('reno-theme') === 'dark' ? 'dark' : 'light');
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('reno-theme', theme);
  }, [theme]);
  return { theme, toggleTheme: () => setTheme((value) => value === 'dark' ? 'light' : 'dark') };
}
