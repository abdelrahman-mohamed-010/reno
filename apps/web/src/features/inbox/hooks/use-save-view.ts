import { useState, type FormEvent } from 'react';
import { useMutation } from 'convex/react';
import { useLocation, useSearchParams } from 'react-router';
import { viewQuery } from '@reno/core';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { currentView } from '@/lib/views';
import { useWorkspace } from '@/lib/workspace';

/** Saving the inbox's filters as a view in the sidebar, under a name that starts from `suggestion`. */
export function useSaveView(attention: boolean, suggestion: string) {
  const { snapshot, workspaceId, toast } = useWorkspace();
  const { pathname } = useLocation();
  const [query] = useSearchParams();
  const save = useMutation(api.inbox.views.save);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  return {
    /** The view this page already is, which then names it. */
    current: currentView(snapshot.views, pathname, query),
    open, name, saving, setName,
    setOpen(next: boolean) { setOpen(next); if (next) setName(suggestion); },
    async submit(event: FormEvent) {
      event.preventDefault();
      setSaving(true);
      try {
        await save({ workspaceId, name, path: attention ? 'inbox' : 'all', query: viewQuery(query) });
        setOpen(false);
        toast(`“${name.trim()}” is in the sidebar under Views`);
      } catch (error) { toast(readableError(error)); }
      finally { setSaving(false); }
    },
  };
}
