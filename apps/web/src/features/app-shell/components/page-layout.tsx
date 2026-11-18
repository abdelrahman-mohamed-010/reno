import type { ReactNode } from 'react';
import { IconButton } from '@reno/ui';
import { useWorkspace } from '@/lib/workspace';
import { useShell } from '../context';

export function WorkspaceMobileHeader() {
  const { openNavigation } = useShell();
  const { workspaceName } = useWorkspace();
  return <div className="mobileTop">
    <IconButton icon="menu" label="Open navigation" onClick={openNavigation}/><strong className="truncate">{workspaceName}</strong>
  </div>;
}

export function WorkspacePage({ children }: { children: ReactNode }) {
  return <><WorkspaceMobileHeader/><div className="pageScroll"><div className="pageContent">{children}</div></div></>;
}
