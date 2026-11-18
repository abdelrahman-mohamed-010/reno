import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { ConvexReactClient } from 'convex/react';
import { ConvexAuthProvider } from '@convex-dev/auth/react';
import { Empty, TooltipProvider } from '@reno/ui';
import { Reno } from './routes/reno';

const element = document.getElementById('root');
if (!element) throw new Error('Reno requires a root element.');

const convexUrl = import.meta.env.VITE_CONVEX_URL;
createRoot(element).render(convexUrl
  ? <ConvexAuthProvider client={new ConvexReactClient(convexUrl)}>
    <TooltipProvider delayDuration={250}><BrowserRouter><Reno/></BrowserRouter></TooltipProvider>
  </ConvexAuthProvider>
  : <main className="launch"><Empty icon="plug" title="Connect Reno to Convex">Set VITE_CONVEX_URL or start the local workspace with pnpm dev.</Empty></main>);
