import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useAction } from 'convex/react';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { settingsRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';

const callbackUrl = () => `${window.location.origin}/integrations/github/callback`;

/** Runs once, even when React mounts effects twice: a GitHub sign-in code can only be used once. */
function useOnce(run: () => void) {
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    run();
  });
}

/** After installing: Reno doesn't trust the installation ID yet, so it asks GitHub to prove it belongs to this person. */
export function useGithubSetup() {
  const [params] = useSearchParams();
  const begin = useAction(api.integrations.githubApp.beginVerify);
  const { workspaceId } = useWorkspace();
  const [error, setError] = useState<string>();
  useOnce(() => {
    const installationId = Number(params.get('installation_id'));
    if (!Number.isSafeInteger(installationId) || installationId <= 0) {
      setError('GitHub didn’t say which installation was made. Start again from Integrations.');
      return;
    }
    begin({ installationId, redirectUri: callbackUrl() })
      .then((url) => window.location.assign(url), (failure: unknown) => setError(readableError(failure, 'Reno couldn’t continue the install.')));
  });
  return { error, back: workspaceHref(settingsRoutes.integrations, workspaceId) };
}

/** After signing in: Reno checks the installation is this person's, then connects it to the workspace they started from. */
export function useGithubCallback() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { toast, workspaceId: current } = useWorkspace();
  const finish = useAction(api.integrations.githubApp.finishVerify);
  const [error, setError] = useState<string>();
  useOnce(() => {
    const code = params.get('code');
    const state = params.get('state');
    if (!code || !state) {
      setError(params.get('error_description') ?? 'GitHub didn’t complete the sign-in. Start again from Integrations.');
      return;
    }
    finish({ code, state, redirectUri: callbackUrl() }).then(({ workspaceId, account }) => {
      toast(`GitHub connected: ${account}`);
      navigate(workspaceHref(settingsRoutes.integrations, workspaceId), { replace: true });
    }, (failure: unknown) => setError(readableError(failure, 'Reno couldn’t connect GitHub.')));
  });
  return { error, back: workspaceHref(settingsRoutes.integrations, current) };
}
