import { describe, expect, it, vi } from 'vitest';
import {
  formatAttentionCount,
  formatTabTitle,
  routeTitle,
  syncAppBadge,
  syncFavicons,
} from '@/features/app-shell/hooks/use-tab-badge';

function fakeLink(initial: Record<string, string>) {
  const attrs = new Map(Object.entries(initial));
  const setAttribute = vi.fn((name: string, value: string) => { attrs.set(name, value); });
  return {
    getAttribute: (name: string) => attrs.get(name) ?? null,
    setAttribute,
    href: () => attrs.get('href'),
  };
}

describe('tab badge formatting', () => {
  it('formats Needs attention counts identically to the sidebar', () => {
    expect(formatAttentionCount(undefined)).toBeUndefined();
    expect(formatAttentionCount({ attention: 0, partial: false })).toBeUndefined();
    expect(formatAttentionCount({ attention: 0, partial: true })).toBeUndefined();
    expect(formatAttentionCount({ attention: 3, partial: false })).toBe('3');
    expect(formatAttentionCount({ attention: 100, partial: true })).toBe('100+');
  });

  it('maps workspace routes to concise page titles', () => {
    expect(routeTitle('/inbox')).toBeUndefined();
    expect(routeTitle('/all')).toBe('All actions');
    expect(routeTitle('/actions/act_123')).toBe('Action');
    expect(routeTitle('/workflows')).toBe('Workflows');
    expect(routeTitle('/workflows/wf_1')).toBe('Workflows');
    expect(routeTitle('/workflows/templates')).toBe('Templates');
    expect(routeTitle('/workflows/runs')).toBe('Workflow runs');
    expect(routeTitle('/workflows/settings')).toBe('Automation');
    expect(routeTitle('/docs/using-reno')).toBe('Docs');
    expect(routeTitle('/onboarding')).toBe('Link agents');
    expect(routeTitle('/settings')).toBe('Settings');
    expect(routeTitle('/settings/devices')).toBe('Devices');
    expect(routeTitle('/settings/integrations')).toBe('Integrations');
    expect(routeTitle('/settings/rules')).toBe('Capture and claims');
  });

  it('keeps single-workspace inbox tabs compact and shows workspace names when multiple exist', () => {
    expect(formatTabTitle({ pathname: '/inbox', unread: { attention: 0 }, workspaceName: 'Personal', multiWorkspace: false }))
      .toBe('Reno');
    expect(formatTabTitle({ pathname: '/inbox', unread: { attention: 3 }, workspaceName: 'Personal', multiWorkspace: false }))
      .toBe('(3) Reno');
    expect(formatTabTitle({ pathname: '/workflows', unread: { attention: 2 }, workspaceName: 'Personal', multiWorkspace: false }))
      .toBe('(2) Workflows · Reno');
    expect(formatTabTitle({ pathname: '/inbox', unread: { attention: 4 }, workspaceName: 'Acme Corp', multiWorkspace: true }))
      .toBe('(4) Acme Corp · Reno');
    expect(formatTabTitle({ pathname: '/workflows/runs', unread: { attention: 100, partial: true }, workspaceName: 'Acme Corp', multiWorkspace: true }))
      .toBe('(100+) Workflow runs · Acme Corp · Reno');
  });
});

describe('favicon and app badge syncing', () => {
  it('swaps SVG and ICO favicons without redundant DOM writes', () => {
    const ico = fakeLink({ rel: 'icon', href: '/favicon.ico', sizes: '32x32' });
    const svg = fakeLink({ rel: 'icon', type: 'image/svg+xml', href: '/reno.svg' });
    const root = { querySelectorAll: () => [ico, svg] };

    syncFavicons(false, root);
    expect(ico.setAttribute).not.toHaveBeenCalled();
    expect(svg.setAttribute).not.toHaveBeenCalled();

    syncFavicons(true, root);
    expect(ico.href()).toBe('/favicon-alert.ico');
    expect(svg.href()).toBe('/reno-alert.svg');
    expect(ico.setAttribute).toHaveBeenCalledTimes(1);
    expect(svg.setAttribute).toHaveBeenCalledTimes(1);

    // Calling again in the same state does not trigger another browser refetch.
    syncFavicons(true, root);
    expect(ico.setAttribute).toHaveBeenCalledTimes(1);
    expect(svg.setAttribute).toHaveBeenCalledTimes(1);

    syncFavicons(false, root);
    expect(ico.href()).toBe('/favicon.ico');
    expect(svg.href()).toBe('/reno.svg');
  });

  it('updates and clears the PWA app badge safely even when unsupported or rejected', async () => {
    const setAppBadge = vi.fn().mockResolvedValue(undefined);
    const clearAppBadge = vi.fn().mockResolvedValue(undefined);

    syncAppBadge(5, { setAppBadge, clearAppBadge });
    expect(setAppBadge).toHaveBeenCalledWith(5);
    expect(clearAppBadge).not.toHaveBeenCalled();

    syncAppBadge(0, { setAppBadge, clearAppBadge });
    expect(clearAppBadge).toHaveBeenCalledTimes(1);

    // Unsupported browser: no throw
    expect(() => syncAppBadge(2, {})).not.toThrow();

    // Rejected promise: handled quietly
    const failing = vi.fn().mockRejectedValue(new Error('not allowed'));
    expect(() => syncAppBadge(2, { setAppBadge: failing })).not.toThrow();
    await Promise.resolve();
  });
});
