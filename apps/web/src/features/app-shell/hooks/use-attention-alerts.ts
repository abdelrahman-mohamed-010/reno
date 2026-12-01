import { useEffect, useRef } from 'react';
import { useQuery } from 'convex/react';
import { useNavigate } from 'react-router';
import { displayTitle, flagReasons, plainPreview, type Action } from '@reno/core';
import { alertSoundReady, alertsReady, useAlertSoundSwitch, useAlertsSwitch } from '@/hooks/use-browser-alerts';
import { playAlertSound } from '@/lib/alert-sound';
import { api, type Id } from '@/lib/convex';
import { routes, withQuery, workspaceHref } from '@/lib/routing';

const watched = 10;

/**
 * While this tab is open and not focused, alerts for each new item in Needs attention (browser notification and/or
 * subtle sound chime, depending on the person's settings). Clicking a notification brings the tab back and opens the
 * item. The shell remounts per workspace, so this watches one workspace for its whole life.
 */
export function useAttentionAlerts(workspaceId?: Id<'workspaces'>) {
  const navigate = useNavigate();
  const notifyOn = useAlertsSwitch((state) => state.on);
  const soundOn = useAlertSoundSwitch((state) => state.on);
  const active = notifyOn || soundOn;
  const feed = useQuery(api.inbox.items.list, active ? {
    workspaceId, attention: true, apps: [], sessions: [], search: '', paginationOpts: { cursor: null, numItems: watched },
  } : 'skip');
  // What was already in Needs attention when watching started, so only new items alert. When the newest few were all
  // watched, an older item can slide into view as others are reviewed elsewhere: `floor` keeps that from alerting.
  const seen = useRef<{ ids: Set<string>; floor: number }>(undefined);

  useEffect(() => {
    // Switched off: what arrives meanwhile isn't news when it's switched back on.
    if (!feed) { seen.current = undefined; return; }
    const items = feed.page.map(({ item }) => item);
    const floor = items.length < watched ? 0 : Math.min(...items.map(({ at }) => at));
    if (!seen.current) { seen.current = { ids: new Set(items.map(({ id }) => id)), floor }; return; }
    const { ids: known, floor: before } = seen.current;
    const fresh = items.filter(({ id, at }) => !known.has(id) && at >= before);
    for (const { id } of items) known.add(id);
    seen.current.floor = floor;
    if (!fresh.length || (document.visibilityState === 'visible' && document.hasFocus())) return;
    if (alertSoundReady()) void playAlertSound();
    if (!alertsReady()) return;
    const open = (item?: Action) => {
      window.focus();
      const query = new URLSearchParams(item ? { item: item.id } : {});
      void navigate(workspaceHref(withQuery(routes.inbox, query), workspaceId));
    };
    const notify = (title: string, body: string, tag: string, item?: Action) => {
      const note = new Notification(title, { body, tag, icon: '/icon-192.png' });
      note.onclick = () => { open(item); note.close(); };
    };
    if (fresh.length > 3) { notify(`${fresh.length} new actions need attention`, 'Open Reno to review them.', 'reno-attention'); return; }
    for (const item of fresh) {
      const reason = flagReasons(item)[0]?.label;
      const preview = item.content ? plainPreview(item.content) : item.error ?? item.destination;
      notify(displayTitle(item), [reason && `Needs attention: ${reason}`, preview].filter(Boolean).join('\n'), item.id, item);
    }
  }, [feed, navigate, workspaceId]);
}
