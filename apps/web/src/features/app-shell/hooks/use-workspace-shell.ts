import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { flushSync } from 'react-dom';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { useCompactLayout } from '@/hooks/use-compact-layout';
import type { Id } from '@/lib/convex';
import { createQueryClient } from '@/lib/query-client';
import { routes, settingsRoutes, withQuery, workflowRoutes, workspaceHref } from '@/lib/routing';
import { isOverlayTarget, isTextEntry } from '@/lib/shortcuts';

export function useWorkspaceShell(workspaceId?: Id<'workspaces'>) {
  const [queryClient] = useState(createQueryClient);
  const location = useLocation();
  const navigate = useNavigate();
  const compact = useCompactLayout();
  const [query] = useSearchParams();
  const [navOpen, setNavOpen] = useState(false);
  const [detailOnMobile, setDetailOnMobile] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const path = location.pathname;
  const inbox = path === routes.inbox || path === routes.all;
  const inSettings = path === settingsRoutes.profile || path.startsWith(`${settingsRoutes.profile}/`) || path === workflowRoutes.settings;
  const inDocs = path === routes.docs || path.startsWith(`${routes.docs}/`);
  const pageUrl = (href: string) => workspaceHref(href, workspaceId);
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
      if (isOverlayTarget(event)) return;
      if (event.key === 'Escape') { setDetailOnMobile(false); setNavOpen(false); return; }
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || isTextEntry(event)) return;
      event.preventDefault();
      setHiddenOn(undefined);
      if (!inbox) void navigate(workspaceHref(routes.inbox, workspaceId));
      if (compact) setNavOpen(true);
      window.requestAnimationFrame(() => searchRef.current?.focus());
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [compact, inbox, navigate, workspaceId]);


  function changeSearch(event: ChangeEvent<HTMLInputElement>) {
    const next = inbox ? new URLSearchParams(query) : new URLSearchParams();
    next.delete('item');
    if (event.currentTarget.value) next.set('q', event.currentTarget.value);
    else next.delete('q');
    void navigate(pageUrl(withQuery(inbox ? path : routes.inbox, next)), { replace: inbox });
    closeDetail();
  }
  return { queryClient, inbox, detailOnMobile, navOpen, searchRef, inSettings, sidebarHidden,
    search: query.get('q')?.slice(0, 240) ?? '', changeSearch, closeNavigation,
    onNavigate: () => { closeNavigation(); closeDetail(); },
    pickWorkspace: (id: string) => void navigate(workspaceHref(inSettings || inDocs ? path : routes.inbox, id)),
    createWorkspace: (id: string) => void navigate(workspaceHref(settingsRoutes.profile, id)),
    shell: { openNavigation: () => setNavOpen(true), showDetail: () => setDetailOnMobile(true), closeDetail, sidebarHidden, toggleSidebar },
  };
}
