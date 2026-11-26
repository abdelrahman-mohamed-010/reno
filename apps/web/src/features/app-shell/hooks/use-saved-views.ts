import { useRef, useState, type FormEvent } from 'react';
import { useMutation } from 'convex/react';
import { useLocation } from 'react-router';
import type { SavedView } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { focusOpener } from '@/lib/focus';
import { currentView, viewGlyph, viewHref } from '@/lib/views';
import { useWorkspace } from '@/lib/workspace';

/** The sidebar's saved views: which one is open, renaming one, and deleting one (with Undo). */
export function useSavedViews() {
  const { snapshot, workspaceId, toast } = useWorkspace();
  const { pathname, search } = useLocation();
  const save = useMutation(api.inbox.views.save);
  const rename = useMutation(api.inbox.views.rename);
  const remove = useMutation(api.inbox.views.remove);
  const [renaming, setRenaming] = useState<{ id: string; name: string }>();
  // Renaming starts from the view's menu, which is gone by the time the dialog closes.
  const opener = useRef<(event: Event) => void>(undefined);
  const active = currentView(snapshot.views, pathname, new URLSearchParams(search));
  return {
    views: snapshot.views.map((view) => ({ ...view, href: viewHref(view, workspaceId), active: active?.id === view.id, glyph: viewGlyph(view) })),
    /** A view is open, so the plain Needs attention and All actions links aren't. */
    viewOpen: Boolean(active),
    renaming, cancelRename: () => setRenaming(undefined),
    startRename(view: SavedView) { opener.current = focusOpener(); setRenaming({ id: view.id, name: view.name }); },
    returnFocus: (event: Event) => opener.current?.(event),
    setName: (name: string) => setRenaming((current) => current && { ...current, name }),
    async submitRename(event: FormEvent) {
      event.preventDefault();
      if (!renaming) return;
      try { await rename({ workspaceId, id: renaming.id as Id<'views'>, name: renaming.name }); setRenaming(undefined); }
      catch (error) { toast(readableError(error)); }
    },
    async remove(view: SavedView) {
      try {
        await remove({ workspaceId, id: view.id as Id<'views'> });
        toast(`Deleted “${view.name}”`, { label: 'Undo',
          run: () => void save({ workspaceId, name: view.name, path: view.path, query: view.query }).catch((error: unknown) => toast(readableError(error))) });
      } catch (error) { toast(readableError(error)); }
    },
  };
}
