import { useMutation } from 'convex/react';
import type { Preferences } from '@reno/core';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { useWorkspace } from '@/lib/workspace';

/** The person's preferences, and a change that shows at once while it saves. */
export function usePreferences() {
  const { snapshot, toast } = useWorkspace();
  const save = useMutation(api.account.preferences.update).withOptimisticUpdate((store, changes) => {
    for (const { args, value } of store.getAllQueries(api.workspaces.manage.snapshot)) {
      if (value) store.setQuery(api.workspaces.manage.snapshot, args, { ...value, preferences: { ...value.preferences, ...changes } });
    }
  });
  return {
    preferences: snapshot.preferences,
    update: (changes: Partial<Preferences>) => void save(changes).catch((error: unknown) => toast(readableError(error))),
  };
}
