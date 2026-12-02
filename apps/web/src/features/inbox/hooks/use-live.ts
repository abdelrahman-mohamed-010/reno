import { useEffect, useState } from 'react';
import { useAction } from 'convex/react';
import { editableComment, type Action } from '@reno/core';
import { api, type Id } from '@/lib/convex';

/**
 * Looks at the item's message when it opens: still there, edited or deleted outside Reno. The server looks at most once
 * every five minutes per item and saves what it saw on the item, so the status line follows on its own. Returns whether
 * Reno is looking right now, for an item it has never looked at.
 */
export function useLiveLook(item: Action | undefined, workspaceId?: Id<'workspaces'>) {
  const refresh = useAction(api.inbox.comments.refreshLive);
  const [looking, setLooking] = useState<string>();
  // Only messages Reno can find exactly, that aren't known to be gone or undone; never a push or a database change.
  const id = item && item.result === 'ok' && !item.undone && item.live?.state !== 'deleted' && editableComment(item) ? item.id : undefined;
  useEffect(() => {
    if (!id) return;
    let current = true;
    setLooking(id);
    // What Reno can't see comes back as "can't tell" on the item; a failed request changes nothing on screen.
    refresh({ workspaceId, actionId: id }).catch(() => undefined).finally(() => { if (current) setLooking(undefined); });
    return () => { current = false; };
  }, [id, workspaceId, refresh]);
  return Boolean(id && looking === id && !item?.live);
}
