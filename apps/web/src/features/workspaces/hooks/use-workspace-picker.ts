import { useRef, useState, type FormEvent } from 'react';
import { useMutation as useConvexMutation } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import { api, type Id } from '@/lib/convex';

export function useWorkspacePicker(onCreate: (id: Id<'workspaces'>) => void, onError: (error: unknown) => void) {
  const create = useConvexMutation(api.workspaces.manage.create);
  const trigger = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const request = useMutation({
    mutationFn: (name: string) => create({ name }),
    onSuccess: (id) => { setOpen(false); onCreate(id); },
    onError,
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!request.isPending) request.mutate(String(new FormData(event.currentTarget).get('name') ?? ''));
  }
  return { open, setOpen, pending: request.isPending, trigger, nameInput, submit };
}
