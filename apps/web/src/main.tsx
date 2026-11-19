import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { ConvexReactClient } from 'convex/react';
import { ConvexAuthProvider } from '@convex-dev/auth/react';
import { Empty, TooltipProvider } from '@reno/ui';
import { Reno } from './routes/reno';

const element = document.getElementById('root');
if (!element) throw new Error('Reno requires a root element.');

const convexUrl = import.meta.env.VITE_CONVEX_URL;
// A data router, so pages can hold navigation while they finish saving (the workflow editor). Reno's own routes
// stay in <Routes> below this one route.
const router = createBrowserRouter([{ path: '*', element: <Reno/> }]);
createRoot(element).render(convexUrl
  ? <ConvexAuthProvider client={new ConvexReactClient(convexUrl)}>
    <TooltipProvider delayDuration={250}><RouterProvider router={router}/></TooltipProvider>
  </ConvexAuthProvider>
  : <main className="launch"><Empty icon="plug" title="Connect Reno to Convex">Set VITE_CONVEX_URL or start the local workspace with pnpm dev.</Empty></main>);
