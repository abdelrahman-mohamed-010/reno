import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useMutation as useConvexMutation } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import type { WorkspaceOption } from '@reno/core';
import { useNavigate } from 'react-router';
import { api, type Id } from '@/lib/convex';
import { routes } from '@/lib/routing';
import { readableError, type Toast } from '@/lib/feedback';
import { resizeLogo } from '../lib/logo';

export function useWorkspaceProfile(workspace: WorkspaceOption, workspaceId: Id<'workspaces'> | undefined, toast: Toast) {
  const update = useConvexMutation(api.workspaces.manage.updateProfile);
  const removeWorkspace = useConvexMutation(api.workspaces.manage.remove);
  const navigate = useNavigate();
  // Leave the workspace first, so nothing on screen reads it while it is deleted.
  const remove = workspaceId ? () => {
    void navigate(routes.inbox);
    void removeWorkspace({ workspaceId }).then(() => toast(`${workspace.name} deleted`), (error) => toast(readableError(error)));
  } : undefined;
  const fileInput = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<{ name: string; logo?: string | null }>({ name: workspace.name });
  const image = useMutation({
    mutationFn: async (file: File) => {
      if (file.size > 10_000_000 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
        throw new Error('Choose a PNG, JPG, or WebP image under 10 MB.');
      }
      try { return await resizeLogo(file); }
      catch { throw new Error('Reno couldn’t read that image. Choose another file.'); }
    },
    onSuccess: (logo) => setDraft((previous) => ({ ...previous, logo })),
  });
  const save = useMutation({
    mutationFn: () => update({ workspaceId, ...draft }),
    onSuccess: () => toast('Workspace profile saved'),
  });
  const preview = draft.logo === undefined ? workspace.logo : draft.logo ?? undefined;
  const changed = draft.name.trim() !== workspace.name || preview !== workspace.logo;
  const busy = image.isPending || save.isPending;
  function selectFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file && !busy) { save.reset(); image.mutate(file); }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !changed) return;
    image.reset();
    save.mutate();
  }
  return {
    name: draft.name, preview, changed, busy, reading: image.isPending, saving: save.isPending, fileInput, selectFile, submit, remove,
    setName: (name: string) => setDraft((previous) => ({ ...previous, name })),
    clearLogo: () => setDraft((previous) => ({ ...previous, logo: null })),
    chooseLogo: () => fileInput.current?.click(),
    error: save.error ? readableError(save.error) : image.error?.message,
  };
}
