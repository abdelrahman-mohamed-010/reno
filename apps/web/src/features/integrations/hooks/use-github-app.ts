import { useAction, useQuery } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import type { WorkspacePageProps } from '@/lib/workspace';

/** Where an installation is managed on GitHub: the org's settings, or the user's. */
export const manageUrl = (account: string, type: string) => type === 'Organization'
  ? `https://github.com/organizations/${encodeURIComponent(account)}/settings/installations`
  : 'https://github.com/settings/installations';

export function useGithubApp({ snapshot, workspaceId, toast }: WorkspacePageProps) {
  const config = useQuery(api.system.config.config);
  const start = useAction(api.integrations.githubApp.startInstall);
  const install = useMutation({
    mutationFn: () => start({ workspaceId }),
    onSuccess: (url) => window.location.assign(url),
    onError: (error) => toast(readableError(error, 'Reno couldn’t start the GitHub App install.')),
  });
  const connection = snapshot.integrations.find((row) => row.provider === 'github');
  return {
    available: Boolean(config?.githubApp),
    installations: connection?.githubApp?.installations ?? [],
    usesToken: Boolean(connection?.connected && !connection.githubApp),
    warning: connection?.warning,
    installing: install.isPending,
    install: () => install.mutate(),
  };
}

export type GithubApp = ReturnType<typeof useGithubApp>;
