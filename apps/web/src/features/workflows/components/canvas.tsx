import { Background, BackgroundVariant, ReactFlow, type EdgeTypes, type NodeProps, type NodeTypes } from '@xyflow/react';
import { CanvasEdge, NodeCard, StickyNote } from '@reno/ui/canvas';
import { Button, Empty, Icon, IconButton } from '@reno/ui';
import { AddStepContext, useCanvas, type AddFrom } from '../hooks/use-canvas';
import { useNodeView } from '../hooks/use-node-view';
import { useNoteView } from '../hooks/use-note-view';

function StepNode({ id }: NodeProps) {
  const view = useNodeView(id);
  return view && <NodeCard {...view}/>;
}
function NoteNode({ id }: NodeProps) {
  const view = useNoteView(id);
  return view && <StickyNote {...view}/>;
}
const nodeTypes: NodeTypes = { step: StepNode, note: NoteNode };
const edgeTypes: EdgeTypes = { step: CanvasEdge };
const multiSelect = ['Meta', 'Control'];

export function WorkflowCanvas({ onInspect, onPick, onProblem, empty, readOnly, dryRun }: {
  onInspect: (id: string | null) => void; onPick: (from: AddFrom | null) => void; onProblem: (message: string) => void; empty: boolean; readOnly: boolean;
  /** The Dry run button at the bottom of the canvas, and whether its panel is open. */
  dryRun?: { open: boolean; onClick: () => void };
}) {
  const canvas = useCanvas({ onInspect, onPick, onProblem });
  return <div className="wfCanvas" ref={canvas.container}>
    <AddStepContext value={readOnly ? null : onPick}>
    <ReactFlow aria-label="Workflow steps" nodes={canvas.nodes} edges={canvas.edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
      onNodesChange={canvas.onNodesChange} onEdgesChange={canvas.onEdgesChange} onConnect={canvas.onConnect} onConnectEnd={canvas.onConnectEnd}
      isValidConnection={canvas.isValidConnection} onNodeDragStart={canvas.onNodeDragStart} onNodeDragStop={canvas.onNodeDragStop}
      onSelectionDragStart={canvas.onNodeDragStart} onSelectionDragStop={canvas.onNodeDragStop}
      onNodeClick={canvas.onNodeClick} onPaneClick={canvas.onPaneClick} onMoveEnd={canvas.onMoveEnd}
      deleteKeyCode={null} selectionKeyCode="Shift" multiSelectionKeyCode={multiSelect} disableKeyboardA11y
      nodesDraggable={!readOnly} nodesConnectable={!readOnly} snapToGrid snapGrid={[10, 10]} connectionRadius={28}
      fitView fitViewOptions={{ padding: 0.25, maxZoom: 1.1 }} minZoom={0.25} maxZoom={1.75} proOptions={{ hideAttribution: true }}>
      <Background variant={BackgroundVariant.Dots} gap={18} size={1}/>
    </ReactFlow>
    </AddStepContext>
    {!readOnly && <div className="wfCanvasTools" data-place="top-right">
      <IconButton boxed icon="plus" label="Add a step" onClick={() => onPick(null)}/>
      <IconButton boxed icon="note" label="Add a note" onClick={canvas.addNote}/>
    </div>}
    <div className="wfCanvasTools" data-place="bottom-left">
      <IconButton boxed icon="fit" label="Fit to screen" onClick={canvas.fit}/>
      <IconButton boxed icon="zoomIn" label="Zoom in" onClick={canvas.zoomIn}/>
      <IconButton boxed icon="zoomOut" label="Zoom out" onClick={canvas.zoomOut}/>
      {!readOnly && <IconButton boxed icon="tidy" label="Tidy up (Shift+Alt+T)" onClick={canvas.tidy}/>}
    </div>
    {dryRun && !empty && !readOnly && <div className="wfCanvasTools" data-place="bottom-center">
      <Button variant="primary" className="wfDryRun" aria-pressed={dryRun.open} onClick={dryRun.onClick}><Icon name="play" size={14}/>Dry run</Button>
    </div>}
    {empty && !readOnly && <div className="wfEmptyCanvas">
      <Empty icon="zap" title="Start with a trigger" action={<Button variant="primary" onClick={() => onPick(null)}><Icon name="plus" size={14}/>Add a trigger</Button>}>
        A trigger decides when the workflow runs, such as when a claim didn’t match.
      </Empty>
    </div>}
  </div>;
}
