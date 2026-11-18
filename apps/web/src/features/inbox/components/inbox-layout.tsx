import { useId, type ReactNode, type Ref } from 'react';
import { Group, Panel, Separator, type PanelImperativeHandle } from 'react-resizable-panels';

export function InboxLayout({ compact, expanded, listPanel, onListResize, list, detail }: {
  compact: boolean; expanded: boolean; listPanel: Ref<PanelImperativeHandle | null>; onListResize: (size: number) => void;
  list: ReactNode; detail: ReactNode;
}) {
  const listId = useId();
  if (compact) return <>{list}{detail}</>;
  return <Group orientation="horizontal" className="inboxSplit" onLayoutChange={(layout) => onListResize(layout[listId])}>
    <Panel id={listId} panelRef={listPanel} collapsible defaultSize="410px" minSize="225px" maxSize="66%" groupResizeBehavior="preserve-pixel-size">
      <div className="inboxListPane" data-expanded={expanded || undefined} inert={expanded}>{list}</div>
    </Panel>
    <Separator className="splitHandle" data-expanded={expanded || undefined} aria-label="Resize action list and detail"/>
    <Panel minSize="225px"><div className="grid size-full min-h-0">{detail}</div></Panel>
  </Group>;
}
