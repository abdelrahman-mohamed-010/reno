import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { useLocation, useNavigate } from 'react-router';
import { useCompactLayout } from '@/hooks/use-compact-layout';
import { createQueryClient } from '@/lib/query-client';
import { routes, settingsRoutes, workflowRoutes, workspaceHref } from '@/lib/routing';
import { isOverlayTarget } from '@/lib/shortcuts';

export function useWorkspaceShell() {
  const [queryClient] = useState(createQueryClient);
  const location = useLocation();
  const navigate = useNavigate();
  const compact = useCompactLayout();
  const [navOpen, setNavOpen] = useState(false);
  const [detailOnMobile, setDetailOnMobile] = useState(false);
  const path = location.pathname;
  const inbox = path === routes.inbox || path === routes.all;
  const inSettings = path === settingsRoutes.profile || path.startsWith(`${settingsRoutes.profile}/`) || path === workflowRoutes.settings;
  const inDocs = path === routes.docs || path.startsWith(`${routes.docs}/`);
  const closeNavigation = () => setNavOpen(false);
  const closeDetail = () => setDetailOnMobile(false);
  // The sidebar stays hidden only on the page that hid it, so no other page opens without navigation.
  const page = inbox ? routes.inbox : path;
  const [hiddenOn, setHiddenOn] = useState<string>();
  const sidebarHidden = !compact && hiddenOn === page;
  const toggleSidebar = () => {
    const change = () => setHiddenOn(sidebarHidden ? undefined : page);
    if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) change();
    else void document.startViewTransition(() => flushSync(change));
  };

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (isOverlayTarget(event) || event.key !== 'Escape') return;
      setDetailOnMobile(false);
      setNavOpen(false);
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, []);

  return { queryClient, inbox, detailOnMobile, navOpen, inSettings, sidebarHidden, compact, toggleSidebar, closeNavigation,
    onNavigate: () => { closeNavigation(); closeDetail(); },
    pickWorkspace: (id: string) => void navigate(workspaceHref(inSettings || inDocs ? path : routes.inbox, id)),
    createWorkspace: (id: string) => void navigate(workspaceHref(settingsRoutes.profile, id)),
    shell: { openNavigation: () => setNavOpen(true), showDetail: () => setDetailOnMobile(true), closeDetail, sidebarHidden, toggleSidebar },
  };
}
