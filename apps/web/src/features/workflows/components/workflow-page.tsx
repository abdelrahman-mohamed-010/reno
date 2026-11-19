import { Link, NavLink } from 'react-router';
import { ReactFlowProvider } from '@xyflow/react';
import {
  Button, Chip, Empty, FormActions, Hint, Icon, IconButton, Input, Menu, MenuContent, MenuItem, MenuPortal, MenuSeparator, MenuTrigger, Modal, Skeleton, Switch,
} from '@reno/ui';
import type { Id } from '@/lib/convex';
import { whenOf } from '@/lib/format';
import { WorkspaceMobileHeader } from '@/features/app-shell';
import { EditorContext } from '../hooks/use-editor';
import { EditorEnvironmentContext } from '../hooks/use-canvas';
import { useEditorPage, type EditorPage } from '../hooks/use-editor-page';
import { useWorkflowPageRoute } from '../hooks/use-workflow-route';
import type { SaveState } from '../hooks/use-workflow-editor';
import { WorkflowCanvas } from './canvas';
import { Inspector } from './inspector';
import { RunDetail, RunsList } from './runs-view';
import { StepPicker } from './step-picker';
import { TestPanel } from './test-panel';
import { BuilderPanel } from './builder-panel';
import { CanvasSkeleton } from './skeletons';
import { useDraftPreview } from '../hooks/use-builder';

const saveWords: Record<SaveState, string> = {
  saved: 'Saved', unsaved: 'Unsaved changes', saving: 'Saving…', error: 'Couldn’t save', conflict: 'Changed elsewhere',
};

function TopBar({ page, tab, links }: { page: EditorPage; tab: 'editor' | 'runs'; links: ReturnType<typeof useWorkflowPageRoute>['links'] }) {
  const { editor, toolbar } = page;
  return <div className="wfTop">
    <Button asChild variant="ghost" className="uiIconButton" aria-label="All workflows"><Link to={links.list}><Icon name="arrowLeft"/></Link></Button>
    <Input className="wfName" aria-label="Workflow name" value={toolbar.name} maxLength={80} onChange={(event) => page.rename(event.currentTarget.value)}/>
    <nav className="wfTabs" aria-label="Workflow">
      <NavLink end to={links.editor} aria-current={tab === 'editor' ? 'page' : undefined}>Editor</NavLink>
      <NavLink to={links.runs} aria-current={tab === 'runs' ? 'page' : undefined}>Runs</NavLink>
    </nav>
    <div className="wfTopEnd">
      <span className="wfSaved" data-state={editor.saveState} role="status" aria-live="polite">
        <Icon name={editor.saveState === 'saved' ? 'check' : editor.saveState === 'saving' ? 'refresh' : editor.saveState === 'unsaved' ? 'clock' : 'alert'} size={13}/>
        <span className="wfSavedText">{saveWords[editor.saveState]}</span>
      </span>
      {tab === 'editor' && !page.environment.readOnly && <div className="wfTopGroup">
        <IconButton icon="undo" label="Undo" aria-keyshortcuts="Control+Z Meta+Z" disabled={!toolbar.canUndo} onClick={page.undo}/>
        <IconButton icon="redo" label="Redo" aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z" disabled={!toolbar.canRedo} onClick={page.redo}/>
        <IconButton icon="trash" label="Delete selected" aria-keyshortcuts="Delete" disabled={!toolbar.selected} onClick={page.removeSelected}/>
      </div>}
      {tab === 'editor' && !page.runId && <Button size="sm" className="wfAsk" aria-pressed={page.side === 'builder'} onClick={() => page.openSide('builder')}>
        <Icon name="reno" size={14}/>Ask Reno</Button>}
      {toolbar.problems > 0 && <Hint label={toolbar.firstProblem} side="bottom"><span><Chip tone="warn" icon="alert">{toolbar.problems} to fix</Chip></span></Hint>}
      <div className="wfTopGroup">
        <span className="text-sm text-ink-3">{editor.enabled ? 'On' : 'Off'}</span>
        <Switch label={editor.enabled ? 'Turn the workflow off' : 'Turn the workflow on'} checked={editor.enabled} disabled={editor.pending || !editor.loaded}
          onChange={(enabled) => void editor.setEnabled(enabled)}/>
      </div>
      <Menu>
        <MenuTrigger asChild><IconButton icon="moreHorizontal" label="More workflow actions"/></MenuTrigger>
        <MenuPortal><MenuContent align="end" sideOffset={5} collisionPadding={8}
          className="z-50 min-w-48 rounded-(--radius-frame) border border-line bg-panel p-1 text-ink shadow-(--shadow)">
          <MenuItem className="uiSelectItem" onSelect={() => void editor.duplicate()}><Icon name="copy" size={14}/>Duplicate</MenuItem>
          <MenuSeparator className="my-1 border-t border-line"/>
          <MenuItem className="uiSelectItem text-bad" onSelect={page.askDelete}><Icon name="trash" size={14}/>Delete workflow…</MenuItem>
        </MenuContent></MenuPortal>
      </Menu>
    </div>
  </div>;
}

function Banners({ page }: { page: EditorPage }) {
  const { editor, toolbar, run } = page;
  return <>
    {page.draft && !page.runId && <div className="wfBanner" data-tone="brand" role="status">
      <Icon name="reno" size={15}/>
      <span>You’re looking at Reno’s draft. Apply or discard it in the builder to edit the workflow again.</span>
    </div>}
    {page.runId && <div className="wfBanner" data-tone="warn" role="status">
      <Icon name="preview" size={14}/>
      <span>{run ? `Showing the run from ${whenOf(run.run.at)}: ${run.steps.length} step${run.steps.length === 1 ? '' : 's'} ran. Editing is off while you look.` : <Skeleton className="inline-block h-3 w-64 align-middle motion-safe:animate-pulse"/>}</span>
      <Button size="sm" onClick={page.closeRun}>Back to editing</Button>
    </div>}
    {editor.saveState === 'conflict' && <div className="wfBanner" data-tone="bad" role="alert">
      <span>This workflow changed in another tab or window. Reload to see that version, or keep yours and replace it.</span>
      <Button size="sm" onClick={editor.reload}>Reload</Button><Button size="sm" onClick={editor.overwrite}>Keep mine</Button>
    </div>}
    {editor.saveState === 'error' && <div className="wfBanner" data-tone="bad" role="alert">
      <span>{editor.saveError}</span><Button size="sm" onClick={editor.saveNow}>Try again</Button>
    </div>}
    {editor.enabled && toolbar.problems > 0 && !page.runId && <div className="wfBanner" data-tone="warn" role="status">
      <span>This workflow is on, but {toolbar.problems === 1 ? 'a step has a problem' : `${toolbar.problems} steps have problems`}. Those steps fail when they run until you fix them.</span>
    </div>}
  </>;
}

/** The workflow on the canvas, or the builder's draft while it builds and until it's applied or discarded. */
function CanvasArea({ page }: { page: EditorPage }) {
  const preview = useDraftPreview(page.draft);
  if (preview) {
    return <EditorContext value={preview}><EditorEnvironmentContext value={{ ...page.environment, readOnly: true }}>
      <div className="wfPreviewFrame">
        <WorkflowCanvas empty={false} readOnly onInspect={() => undefined} onPick={() => undefined} onProblem={page.notify}/>
      </div>
    </EditorEnvironmentContext></EditorContext>;
  }
  return <WorkflowCanvas empty={page.toolbar.empty} readOnly={page.environment.readOnly} onInspect={page.inspect} onPick={page.openPicker} onProblem={page.notify}
    dryRun={{ open: page.side === 'test', onClick: () => page.side === 'test' ? page.closePanels() : page.openSide('test') }}/>;
}

function Body({ page, route }: { page: EditorPage; route: ReturnType<typeof useWorkflowPageRoute> }) {
  if (route.tab === 'runs') {
    return <div className="wfScroll uiScroll">{route.runId
      ? <RunDetail workflowId={route.id} runId={route.runId as Id<'workflowRuns'>}/>
      : <RunsList workflowId={route.id}/>}</div>;
  }
  const readOnly = page.environment.readOnly;
  // The side panels stay while the canvas is read-only for the builder's draft: the draft is reviewed from the
  // builder panel. Only looking at a past run puts them away.
  return <div className="wfBody">
    <CanvasArea page={page}/>
    {page.picker && !readOnly && <StepPicker from={page.picker.from} onAdded={page.added} onClose={page.closePanels}/>}
    {page.inspecting && <Inspector id={page.inspecting} onClose={page.closePanels}/>}
    {page.side === 'test' && !page.runId && <TestPanel workflowId={route.id} onClose={page.closePanels}/>}
    {page.side === 'builder' && !page.runId && <BuilderPanel workflowId={route.id} onClose={page.closePanels}/>}
  </div>;
}

export function WorkflowPage() {
  const route = useWorkflowPageRoute();
  const page = useEditorPage(route.id);
  const { editor } = page;
  if (editor.missing) return <><WorkspaceMobileHeader/><Empty icon="workflow" title="Workflow unavailable"
    action={<Button asChild><Link to={route.links.list}>All workflows</Link></Button>}>It may have been deleted.</Empty></>;
  return <EditorContext value={editor.store}><EditorEnvironmentContext value={page.environment}><ReactFlowProvider>
    <WorkspaceMobileHeader/>
    <div className="wfEditor">
      <TopBar page={page} tab={route.tab} links={route.links}/>
      <Banners page={page}/>
      {editor.loaded ? <Body page={page} route={route}/> : <CanvasSkeleton/>}
    </div>
    {editor.leaving && <Modal open onOpenChange={(open) => { if (!open) editor.stay(); }} title="Your latest changes aren’t saved"
      description={editor.saveError ?? 'Reno couldn’t save them.'}>
      <FormActions><Button onClick={editor.stay}>Stay</Button><Button variant="danger" onClick={editor.leaveAnyway}>Leave without saving</Button></FormActions>
    </Modal>}
    {page.deleting && <Modal open onOpenChange={(open) => { if (!open) page.cancelDelete(); }} title="Delete this workflow?"
      description="Its runs are deleted too, and changes still waiting in a cancel window are canceled. This can’t be undone.">
      <FormActions><Button onClick={page.cancelDelete}>Cancel</Button>
        <Button variant="danger" disabled={editor.pending} onClick={() => void editor.remove()}>Delete workflow</Button></FormActions>
    </Modal>}
  </ReactFlowProvider></EditorEnvironmentContext></EditorContext>;
}
