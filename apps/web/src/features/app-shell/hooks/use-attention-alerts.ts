import { useEffect, useRef } from 'react';
import { useQuery } from 'convex/react';
import { useNavigate } from 'react-router';
import { displayTitle, flagReasons, plainPreview, type Action } from '@reno/core';
import { alertsReady, useAlertsSwitch } from '@/hooks/use-browser-alerts';
import { api, type Id } from '@/lib/convex';
import { routes, withQuery, workspaceHref } from '@/lib/routing';

const watched = 10;

/**
 * While this tab is open and not in front, shows a browser notification for each new item in Needs attention
 * (one summary when several arrive together). Clicking one brings the tab back and opens the item.
 */
export function useAttentionAlerts(workspaceId?: Id<'workspaces'>) {
  const navigate = useNavigate();
  const on = useAlertsSwitch((state) => state.on);
  const feed = useQuery(api.inbox.items.list, on ? {
    workspaceId, attention: true, apps: [], sessions: [], search: '', paginationOpts: { cursor: null, numItems: watched },
  } : 'skip');
  // What was already in Needs attention when watching started, per workspace, so only new items notify.
  const seen = useRef<{ workspace?: string; ids: Set<string> }>(undefined);

  useEffect(() => {
    if (!feed) return;
    const items = feed.page.map(({ item }) => item);
    if (!seen.current || seen.current.workspace !== workspaceId) {
      seen.current = { workspace: workspaceId, ids: new Set(items.map(({ id }) => id)) };
      return;
    }
    const known = seen.current.ids;
    const fresh = items.filter(({ id }) => !known.has(id));
    for (const { id } of fresh) known.add(id);
    if (!fresh.length || !alertsReady() || (document.visibilityState === 'visible' && document.hasFocus())) return;
    const open = (item?: Action) => () => {
      window.focus();
      const query = new URLSearchParams(item ? { item: item.id } : {});
      void navigate(workspaceHref(withQuery(routes.inbox, query), workspaceId));
    };
    const notify = (title: string, body: string, tag: string, item?: Action) => {
      const note = new Notification(title, { body, tag, icon: '/icon-192.png' });
      note.onclick = () => { open(item)(); note.close(); };
    };
    if (fresh.length > 3) { notify(`${fresh.length} new actions need attention`, 'Open Reno to review them.', 'reno-attention'); return; }
    for (const item of fresh) {
      const reason = flagReasons(item)[0]?.label;
      const preview = item.content ? plainPreview(item.content) : item.error ?? item.destination;
      notify(displayTitle(item), [reason && `Needs attention: ${reason}`, preview].filter(Boolean).join('\n'), item.id, item);
    }
  }, [feed, navigate, workspaceId]);
}
