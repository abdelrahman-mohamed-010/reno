import { Empty } from '@reno/ui';

export function WorkspaceLoading() {
  return <main className="launch"><Empty icon="clock" title="Loading Reno">Connecting to your workspace…</Empty></main>;
}
