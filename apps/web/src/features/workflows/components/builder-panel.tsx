import {
  Button, Callout, Chip, Form, FormActions, Icon, IconButton, Modal, Textarea,
} from '@reno/ui';
import { isNodeType, type WorkflowDefinition } from '@reno/core';
import type { Id } from '@/lib/convex';
import { whenOf } from '@/lib/format';
import { PaginationTail } from '@/components/pagination-tail';
import { entryOf, nodeLabel } from '../nodes/registry';
import { builderSuggestions, useBuilder, useStickToBottom, useStreamedText } from '../hooks/use-builder';
import { ChatSkeleton } from './skeletons';

type Builder = ReturnType<typeof useBuilder>;
type Message = Builder['messages'][number];
type Part = Message['parts'][number];

/** A step's name in the draft, from its ID ("n3"). */
const stepName = (draft: WorkflowDefinition | null, id: unknown) => {
  const node = draft?.nodes.find((candidate) => candidate.id === id);
  return node ? `“${nodeLabel(node)}”` : 'a step';
};
const typeName = (type: unknown) => typeof type === 'string' && isNodeType(type) ? `“${entryOf(type).label}”` : 'a step';

/** What a tool call did, in a line: "Added “Check CI”". */
function toolLine(name: string, input: Record<string, unknown>, draft: WorkflowDefinition | null) {
  switch (name) {
    case 'set_trigger': return `Started it with ${typeName(input.type)}`;
    case 'add_step': return `Added ${typeName(input.type)}`;
    case 'update_step': return `Changed ${stepName(draft, input.step)}`;
    case 'connect': return `Connected ${stepName(draft, input.from)} to ${stepName(draft, input.to)}`;
    case 'disconnect': return `Disconnected ${stepName(draft, input.from)} from ${stepName(draft, input.to)}`;
    case 'remove_step': return 'Removed a step';
    case 'rename_workflow': return `Named it “${String(input.name ?? '')}”`;
    default: return 'Worked on the workflow';
  }
}

/** One thing Reno did, as a line in its reply: done, still going, or tried again after a refusal. */
function ToolLine({ part, draft }: { part: Part; draft: WorkflowDefinition | null }) {
  if (!('toolCallId' in part) || !part.type.startsWith('tool-')) return null;
  const name = part.type.slice('tool-'.length);
  const input = (part.input && typeof part.input === 'object' ? part.input : {}) as Record<string, unknown>;
  const output = 'output' in part && typeof part.output === 'string' ? part.output : undefined;
  const refused = output?.startsWith('Not done') || output?.startsWith('Stopped');
  const running = part.state === 'input-streaming' || part.state === 'input-available';
  const state = running ? 'running' : refused ? 'refused' : 'done';
  return <li className="wfToolLine" data-state={state}>
    <span className="wfToolDot" aria-hidden="true"/>
    <span className="min-w-0">
      {toolLine(name, input, draft)}
      {refused && output && <span className="wfToolNote">{output.replace(/^Not done: /, 'Fixed and tried again: ')}</span>}
    </span>
  </li>;
}

function AssistantText({ text, streaming }: { text: string; streaming: boolean }) {
  const shown = useStreamedText(text, streaming);
  return <p className="wfBuilderText">{shown}</p>;
}

function MessageView({ message, draft }: { message: Message; draft: WorkflowDefinition | null }) {
  if (message.role === 'user') return <div className="wfBuilderMessage" data-role="user"><p>{message.text}</p></div>;
  const streaming = message.status === 'streaming';
  // Reading the workflow isn't a change, so it isn't listed.
  const tools = message.parts.filter((part) => part.type.startsWith('tool-') && part.type !== 'tool-describe_workflow');
  const text = message.parts.filter((part) => part.type === 'text').map((part) => 'text' in part ? part.text : '').join('').trim();
  return <div className="wfBuilderMessage" data-role="assistant">
    {tools.length > 0 && <ul className="wfToolLines" aria-label="What Reno did">{tools.map((part, index) => <ToolLine key={index} part={part} draft={draft}/>)}</ul>}
    {text && <AssistantText text={text} streaming={streaming}/>}
    {message.status === 'failed' && <p className="text-sm text-bad">This reply didn’t finish.</p>}
  </div>;
}

/** Before the first message: what the builder does, and ideas to start from. */
function Intro({ builder }: { builder: Builder }) {
  return <div className="wfBuilderIntro">
    <span className="wfBuilderMark" aria-hidden="true"><Icon name="reno" size={30}/></span>
    <h3>What should this workflow do?</h3>
    <p>Describe it in your own words. Reno adds the steps on the canvas as you watch, and nothing changes until you apply it.</p>
    <ul className="wfIdeas" aria-label="Ideas">
      {builderSuggestions.map((idea) => <li key={idea}>
        <Button variant="ghost" className="wfIdea" disabled={builder.busy} onClick={() => void builder.submit(idea)}>
          <span>{idea}</span><Icon name="arrowUp" size={13}/>
        </Button>
      </li>)}
    </ul>
  </div>;
}

/** Below the conversation: building, or the draft waiting for review. */
function StatusBar({ builder }: { builder: Builder }) {
  const { draft, status } = builder;
  if (status === 'building') {
    return <div className="wfBuilderBar" role="status">
      <span className="wfBuilderBarText"><span className="wfSpinner" aria-hidden="true"/>Building on the canvas…</span>
      <Button size="sm" onClick={builder.stop}>Stop</Button>
    </div>;
  }
  if ((status === 'ready' || status === 'failed') && draft) {
    const steps = `${draft.nodes.length} step${draft.nodes.length === 1 ? '' : 's'}`;
    return <div className="wfBuilderBar" data-tone={builder.error ? 'warn' : undefined}>
      <div className="wfBuilderBarText grid gap-1">
        <strong>{builder.error ? 'Stopped partway' : 'Draft ready'}</strong>
        <span className="flex flex-wrap items-center gap-(--space-2)">
          {steps}{builder.problems.length > 0 && <Chip tone="warn">{builder.problems.length} to fill in after</Chip>}
        </span>
        {builder.error && <span className="text-xs text-warn">{builder.error}</span>}
      </div>
      <div className="flex shrink-0 gap-(--space-2)">
        <Button size="sm" disabled={builder.busy} onClick={builder.discard}>Discard</Button>
        <Button size="sm" variant="primary" disabled={builder.busy} onClick={builder.apply}>Apply</Button>
      </div>
    </div>;
  }
  if (status === 'failed' && builder.error) return <div className="px-(--space-6) pb-(--space-4)"><Callout tone="bad" size="sm">{builder.error}</Callout></div>;
  return null;
}

/** Earlier chats about this workflow, most recent first, loading more as you scroll. */
function History({ builder }: { builder: Builder }) {
  return <div className="wfBuilderBody uiScroll">
    {builder.locked && <p className="text-xs text-ink-3">{builder.locked} to open another chat.</p>}
    {builder.chatsStatus !== 'LoadingFirstPage' && builder.chats.length === 0
      ? <p className="text-sm text-ink-3">No chats yet. Your first message starts one.</p>
      : <ul className="wfChats" aria-label="Chats">
        {builder.chats.map((chat) => <li key={chat.id}>
          <Button variant="ghost" className="wfChat" aria-current={chat.open || undefined} disabled={builder.busy || (!chat.open && Boolean(builder.locked))}
            onClick={() => chat.open ? builder.showChat() : builder.openChat(chat.id)}>
            <span className="wfChatTitle">{chat.title}</span>
            <span className="wfChatWhen">{chat.open ? 'Open now' : whenOf(chat.updatedAt)}</span>
          </Button>
        </li>)}
      </ul>}
    <PaginationTail status={builder.chatsStatus} loadMore={builder.loadChats} size={20} compact/>
  </div>;
}

/** Ask Reno: build the workflow by describing it. Reno builds a draft on the canvas, then you apply it or keep talking. */
export function BuilderPanel({ workflowId, onClose }: { workflowId: Id<'workflows'>; onClose: () => void }) {
  const builder = useBuilder(workflowId);
  const empty = !builder.loading && builder.messages.length === 0;
  const refining = Boolean(builder.draft) && builder.status === 'ready';
  const body = useStickToBottom();
  const history = builder.view === 'history';
  return <aside className="wfDrawer wfSidePanel wfBuilder" aria-label="Ask Reno">
    <div className="wfDrawerHead">
      {history
        ? <h2><IconButton icon="arrowLeft" label="Back to the chat" onClick={builder.showChat}/>Chats</h2>
        : <h2><Icon name="reno" size={16}/>Ask Reno</h2>}
      <div className="flex items-center gap-1">
        {!history && builder.available !== false && <IconButton icon="history" label="Chats" onClick={builder.showHistory}/>}
        {builder.available !== false && <IconButton icon="compose" label="New chat"
          disabled={builder.busy || Boolean(builder.locked) || (!history && empty)} onClick={builder.newChat}/>}
        <IconButton icon="x" label="Close" onClick={onClose}/>
      </div>
    </div>

    {builder.available === false ? <div className="p-(--space-6)">
      <Callout tone="warn" title="Ask Reno needs an AI key">Set GOOGLE_GENERATIVE_AI_API_KEY on this Reno server, the same key claim checks use.</Callout>
    </div> : history ? <History builder={builder}/> : <>
      <div ref={body} className="wfBuilderBody uiScroll" aria-live="polite">
        {builder.canLoadOlder && <Button size="sm" variant="ghost" className="self-center" onClick={builder.loadOlder}>Show earlier messages</Button>}
        {builder.loading && <ChatSkeleton/>}
        {empty && <Intro builder={builder}/>}
        {builder.messages.map((message) => <MessageView key={message.key} message={message} draft={builder.draft}/>)}
        {builder.building && builder.messages.at(-1)?.role === 'user' && <p className="wfBuilderThinking" role="status"><span className="wfSpinner" aria-hidden="true"/>Reading your request…</p>}
      </div>

      <div className="wfComposer">
        <StatusBar builder={builder}/>
        <Form onSubmit={(event) => { event.preventDefault(); void builder.submit(); }}>
          <div className="wfComposerBox" data-disabled={builder.building || undefined}>
            <Textarea rows={2} maxLength={2000} value={builder.prompt} disabled={builder.building} aria-label="Describe the workflow"
              placeholder={refining ? 'Ask for a change…' : 'Describe what should happen…'}
              onChange={(event) => builder.setPrompt(event.currentTarget.value)}
              onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void builder.submit(); } }}/>
            <div className="wfComposerRow">
              <span>Enter to send, Shift+Enter for a new line</span>
              <Button type="submit" size="sm" variant="primary" className="wfSend" aria-label="Send"
                disabled={builder.building || builder.busy || !builder.prompt.trim()}><Icon name="arrowUp" size={14}/></Button>
            </div>
          </div>
        </Form>
      </div>
    </>}

    {builder.conflict && <Modal open onOpenChange={(open) => { if (!open) builder.cancelConflict(); }} title="Replace your recent changes?"
      description="You changed the workflow after Reno started this draft. Applying replaces the workflow with the draft, including those changes. Undo puts it back.">
      <FormActions><Button onClick={builder.cancelConflict}>Keep reviewing</Button><Button variant="primary" onClick={builder.apply}>Apply anyway</Button></FormActions>
    </Modal>}
  </aside>;
}
