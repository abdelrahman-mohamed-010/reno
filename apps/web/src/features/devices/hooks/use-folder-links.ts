import { useState, type FormEvent } from 'react';
import { useMutation as useConvexMutation } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import type { LinkedFolder, Machine } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { errorData, type Toast } from '@/lib/feedback';

function folderLinkConflict(error: unknown) {
  const data = errorData(error);
  if (data && typeof data === 'object' && 'code' in data && data.code === 'folder_in_another_workspace' &&
      'folderId' in data && typeof data.folderId === 'string' && 'workspaceId' in data && typeof data.workspaceId === 'string' &&
      'workspaceName' in data && typeof data.workspaceName === 'string') {
    return { folderId: data.folderId, workspaceId: data.workspaceId, workspaceName: data.workspaceName };
  }
}

export function useFolderLinks({ folders, machines, workspaceId, onError, toast }: {
  folders: LinkedFolder[]; machines: Machine[]; workspaceId?: Id<'workspaces'>; onError: (error: unknown) => void; toast: Toast;
}) {
  const link = useConvexMutation(api.capture.folders.link);
  const unlink = useConvexMutation(api.capture.folders.unlink);
  const move = useConvexMutation(api.capture.folders.move);
  const active = machines.filter((machine) => !machine.revokedAt);
  const [open, setOpen] = useState(false);
  const [device, setDevice] = useState('');
  const selected = active.find(({ id }) => id === device);
  const linkRequest = useMutation({
    mutationFn: ({ machineId, path }: { machineId: Id<'machines'>; path: string }) => link({ workspaceId, machineId, path }),
    onSuccess: (id) => {
      setOpen(false);
      toast(folders.some((folder) => folder.id === id) ? 'This folder is already linked to this workspace.' : 'Folder saved. Waiting for the device.');
    },
    onError: (error) => { if (!folderLinkConflict(error)) onError(error); },
  });
  const conflict = folderLinkConflict(linkRequest.error);
  const moveRequest = useMutation({
    mutationFn: (target: NonNullable<typeof conflict>) => move({ workspaceId,
      fromWorkspaceId: target.workspaceId === 'personal' ? undefined : target.workspaceId as Id<'workspaces'>,
      id: target.folderId as Id<'folderLinks'> }),
    onSuccess: () => { setOpen(false); toast('Folder moved to this workspace'); },
    onError,
  });
  const pending = linkRequest.isPending || moveRequest.isPending;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (selected && !pending) linkRequest.mutate({ machineId: selected.id as Id<'machines'>,
      path: String(new FormData(event.currentTarget).get('path') ?? '') });
  }
  return {
    workspaceId, active, open, device, selected, conflict, pending, submit, setOpen, clearConflict: linkRequest.reset,
    changeDevice: (id: string) => { if (!pending) { setDevice(id); linkRequest.reset(); } },
    begin: () => { setDevice(active[0]?.id ?? ''); linkRequest.reset(); setOpen(true); },
    moveFolder: () => { if (conflict && !pending) moveRequest.mutate(conflict); },
    unlinkFolder: (id: string) => void unlink({ workspaceId, id: id as Id<'folderLinks'> }).then(() => toast('Folder unlinked'), onError),
  };
}
