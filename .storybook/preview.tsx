import type { Preview } from '@storybook/react-vite';
import { useEffect } from 'react';
import { TooltipProvider } from '../packages/ui/index';

function Workshop({ theme, children }: { theme: string; children: React.ReactNode }) {
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    return () => { delete document.documentElement.dataset.theme; };
  }, [theme]);
  return <TooltipProvider><div className="p-6">{children}</div></TooltipProvider>;
}

const preview: Preview = {
  globalTypes: {
    theme: { description: 'Reno theme', toolbar: { title: 'Theme', icon: 'circlehollow', items: ['light', 'dark'] } },
  },
  initialGlobals: { theme: 'light' },
  decorators: [(Story, context) => <Workshop theme={context.globals.theme}><Story/></Workshop>],
  parameters: { a11y: { test: 'error' } },
};
export default preview;
