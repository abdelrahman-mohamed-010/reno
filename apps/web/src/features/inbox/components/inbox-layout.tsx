import type { ReactNode } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';

export function InboxLayout({ compact, list, detail }: { compact: boolean; list: ReactNode; detail: ReactNode }) {
  if (compact) return <>{list}{detail}</>;
  return <Group orientation="horizontal" className="size-full">
    <Panel defaultSize="410px" minSize="225px" maxSize="66%" groupResizeBehavior="preserve-pixel-size">
      <div className="grid size-full min-h-0">{list}</div>
    </Panel>
    <Separator className="splitHandle" aria-label="Resize action list and detail"/>
    <Panel minSize="225px"><div className="grid size-full min-h-0">{detail}</div></Panel>
  </Group>;
}
