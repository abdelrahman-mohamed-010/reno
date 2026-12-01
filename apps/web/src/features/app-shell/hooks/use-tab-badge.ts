import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { routes, settingsRoutes, workflowRoutes } from '@/lib/routing';

export interface UnreadOverview {
  attention: number;
  partial?: boolean;
}

const defaultTitle = 'Reno';
const svgIcon = { normal: '/reno.svg', alert: '/reno-alert.svg' } as const;
const icoIcon = { normal: '/favicon.ico', alert: '/favicon-alert.ico' } as const;

type BadgingNavigator = {
  setAppBadge?: (contents?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};

type IconLinkLike = {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
};

type IconRootLike = {
  querySelectorAll(selector: string): Iterable<IconLinkLike>;
};

/** Formats the Needs attention count the same way as the sidebar (e.g. "3" or "100+"). */
export function formatAttentionCount(unread?: UnreadOverview): string | undefined {
  const count = unread?.attention ?? 0;
  if (count <= 0) return undefined;
  return unread?.partial ? `${count}+` : String(count);
}

/** Short page label for non-inbox routes; inbox stays compact so narrow tabs keep "(3) Reno" legible. */
export function routeTitle(pathname: string): string | undefined {
  if (pathname === routes.inbox || pathname === '/') return undefined;
  if (pathname === routes.all) return 'All actions';
  if (pathname.startsWith('/actions/')) return 'Action';
  if (pathname === workflowRoutes.templates) return 'Templates';
  if (pathname === workflowRoutes.allRuns) return 'Workflow runs';
  if (pathname === workflowRoutes.settings) return 'Automation';
  if (pathname === routes.workflows || pathname.startsWith(`${routes.workflows}/`)) return 'Workflows';
  if (pathname === routes.docs || pathname.startsWith(`${routes.docs}/`)) return 'Docs';
  if (pathname === routes.onboarding) return 'Link agents';
  if (pathname === settingsRoutes.devices) return 'Devices';
  if (pathname === settingsRoutes.integrations) return 'Integrations';
  if (pathname === settingsRoutes.rules) return 'Capture and claims';
  if (pathname === settingsRoutes.profile || pathname.startsWith(`${settingsRoutes.profile}/`)) return 'Settings';
  return undefined;
}

/** Builds a scannable browser tab title that puts the urgent count first and distinguishes multiple workspaces. */
export function formatTabTitle({ pathname, unread, workspaceName, multiWorkspace }: {
  pathname: string;
  unread?: UnreadOverview;
  workspaceName?: string;
  multiWorkspace?: boolean;
}): string {
  const count = formatAttentionCount(unread);
  const page = routeTitle(pathname);
  const workspace = multiWorkspace && workspaceName?.trim() ? workspaceName.trim() : undefined;
  const suffix = [page, workspace, defaultTitle].filter(Boolean).join(' · ');
  return count ? `(${count}) ${suffix}` : suffix;
}

/** Swaps both SVG and ICO favicons to the alert variant only when state changes, avoiding icon flicker. */
export function syncFavicons(alert: boolean, root: IconRootLike = document) {
  for (const link of root.querySelectorAll('link[rel="icon"]')) {
    const type = link.getAttribute('type') ?? '';
    const href = link.getAttribute('href') ?? '';
    if (type === 'image/svg+xml' || href.endsWith('.svg')) {
      const next = alert ? svgIcon.alert : svgIcon.normal;
      if (href !== next) link.setAttribute('href', next);
    } else if (href === icoIcon.normal || href === icoIcon.alert) {
      const next = alert ? icoIcon.alert : icoIcon.normal;
      if (href !== next) link.setAttribute('href', next);
    }
  }
}

/** Syncs the OS taskbar/dock badge when installed as a PWA, failing quietly where unsupported. */
export function syncAppBadge(count: number, nav: BadgingNavigator = navigator) {
  try {
    const task = count > 0 ? nav.setAppBadge?.(count) : nav.clearAppBadge?.();
    if (task && typeof task.catch === 'function') void task.catch(() => {});
  } catch {
    // Unsupported or blocked in private/sandboxed contexts.
  }
}

/**
 * Keeps the browser tab title, favicon alert dot, and PWA taskbar/dock badge synced to the active workspace's
 * Needs attention count. Cleans up to default Reno state when leaving the workspace shell (e.g. sign-out).
 */
export function useTabBadge({ unread, workspaceName, multiWorkspace }: {
  unread?: UnreadOverview;
  workspaceName: string;
  multiWorkspace: boolean;
}) {
  const { pathname } = useLocation();
  const attention = unread?.attention ?? 0;
  const partial = Boolean(unread?.partial);

  useEffect(() => {
    document.title = formatTabTitle({ pathname, unread: { attention, partial }, workspaceName, multiWorkspace });
    syncFavicons(attention > 0);
    syncAppBadge(attention);

    const refreshOriginBadge = () => {
      if (document.visibilityState === 'visible') syncAppBadge(attention);
    };
    document.addEventListener('visibilitychange', refreshOriginBadge);
    window.addEventListener('focus', refreshOriginBadge);
    return () => {
      document.removeEventListener('visibilitychange', refreshOriginBadge);
      window.removeEventListener('focus', refreshOriginBadge);
    };
  }, [attention, multiWorkspace, partial, pathname, workspaceName]);

  // Reset only when unmounting the shell (sign-out or workspace switch), not between intermediate route changes.
  useEffect(() => () => {
    document.title = defaultTitle;
    syncFavicons(false);
    syncAppBadge(0);
  }, []);
}
