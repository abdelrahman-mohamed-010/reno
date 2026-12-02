import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, usePaginatedQuery, useQuery } from 'convex/react';
import { useReactFlow } from '@xyflow/react';
import { useSmoothText, useUIMessages } from '@convex-dev/agent/react';
import { checkWorkflow, parseDefinition, sameDefinition, type WorkflowDefinition } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { useWorkspace } from '@/lib/workspace';
import { createEditorStore, toDefinition } from '../store/editor-store';
import { useEditorEnvironment } from './use-canvas';
import { useEditorStore } from './use-editor';

/** Ideas for an empty conversation, from what people most often want first. */
export const builderSuggestions = [
  'Ping me in Slack when a claim is false',
  'When an agent force-pushes, flag it and tell me in Slack, at most once an hour per repository',
  'Ask me before deleting a GitHub comment whose claim didn’t match',
  'When CI fails on a pull request an agent opened, put it in Needs attention',
];

const parsedDraft = (draft: unknown) => {
  const parsed = draft ? parseDefinition(draft) : undefined;
  return parsed?.ok ? parsed.definition : null;
};

/** The builder's state for this workflow: a draft on screen while it builds and until it's applied or discarded. */
export function useBuilderState(workflowId: Id<'workflows'>, open: boolean) {
  const { workspaceId } = useWorkspace();
  const state = useQuery(api.workflows.builder.state, open ? { workspaceId, workflowId } : 'skip');
  const build = state?.build ?? null;
  const draft = useMemo(() => build && build.status !== 'idle' ? parsedDraft(build.draft) : null, [build]);
  return { state, build, draft };
}

/**
 * The draft shown on the canvas instead of the workflow while the builder works on it: a separate, read-only editor
 * store, so the person's workflow (and its autosave) isn't touched until they apply it.
 */
export function useDraftPreview(draft: WorkflowDefinition | null) {
  const [store] = useState(() => createEditorStore());
  const { fitView } = useReactFlow();
  useEffect(() => {
    if (!draft) return;
    store.getState().actions.load(draft, '', 0);
    // The draft grows as Reno builds it: keep all of it in view.
    const frame = requestAnimationFrame(() => void fitView({ duration: 200, padding: 0.25, maxZoom: 1 }));
    return () => cancelAnimationFrame(frame);
  }, [store, draft, fitView]);
  return draft ? store : null;
}

/** The conversation, sending, stopping, and applying or discarding the draft. */
export function useBuilder(workflowId: Id<'workflows'>) {
  const editor = useEditorStore();
  const { readiness } = useEditorEnvironment();
  const { workspaceId, toast } = useWorkspace();
  const { state, build, draft } = useBuilderState(workflowId, true);
  const messages = useUIMessages(api.workflows.builder.messages, build ? { threadId: build.threadId } : 'skip', { initialNumItems: 40, stream: true });
  const send = useMutation(api.workflows.builder.send);
  const stop = useMutation(api.workflows.builder.stop);
  const settle = useMutation(api.workflows.builder.settle);
  const startChat = useMutation(api.workflows.builder.newChat);
  const openChat = useMutation(api.workflows.builder.openChat);
  // The panel shows the open chat, or the list of earlier chats.
  const [view, setView] = useState<'chat' | 'history'>('chat');
  const chats = usePaginatedQuery(api.workflows.builder.history, view === 'history' ? { workspaceId, workflowId } : 'skip', { initialNumItems: 20 });
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const problems = useMemo(() => draft ? checkWorkflow(draft, readiness) : [], [draft, readiness]);

  async function guard(task: () => Promise<unknown>, done?: string) {
    setBusy(true);
    try { await task(); if (done) toast(done); return true; }
    catch (error) { toast(readableError(error)); return false; }
    finally { setBusy(false); }
  }
  const apply = () => {
    if (!draft || !build) return;
    // Applying replaces the workflow with the draft. If it changed since the draft began, say so first.
    const current = toDefinition(editor.getState().graph);
    if (!conflict && build.base && !sameDefinition(current, parsedDraft(build.base))) { setConflict(true); return; }
    setConflict(false);
    const { actions } = editor.getState();
    actions.replaceGraph(draft);
    if (build.name) actions.setName(build.name);
    void guard(() => settle({ workspaceId, workflowId }), 'Applied. Undo puts the workflow back as it was.');
  };
  return {
    available: state?.available, unavailable: state?.problem, status: build?.status, error: build?.error, draft, problems, name: build?.name,
    // Before the first message there's no conversation to load (the query is skipped, which reads as "loading").
    loading: state === undefined || (Boolean(build) && messages.status === 'LoadingFirstPage'),
    messages: build ? messages.results : [], canLoadOlder: Boolean(build) && messages.status === 'CanLoadMore',
    loadOlder: () => messages.loadMore(20), prompt, setPrompt, busy, conflict,
    building: build?.status === 'building',
    submit: async (text = prompt) => {
      if (!text.trim() || busy) return;
      const sent = await guard(() => send({ workspaceId, workflowId, prompt: text.trim(), base: toDefinition(editor.getState().graph) }));
      if (sent) setPrompt('');
    },
    stop: () => void guard(() => stop({ workspaceId, workflowId })),
    apply, cancelConflict: () => setConflict(false),
    discard: () => void guard(() => settle({ workspaceId, workflowId }), 'Discarded. Your workflow is as it was.'),
    /** Why the open chat can't be put away right now, if it can't. */
    locked: build?.status === 'building' ? 'Stop Reno first' : build?.status === 'ready' && draft ? 'Apply or discard the draft first' : undefined,
    newChat: () => void guard(async () => { await startChat({ workspaceId, workflowId }); setView('chat'); setPrompt(''); }),
    view, showHistory: () => setView('history'), showChat: () => setView('chat'),
    chats: chats.results, chatsStatus: chats.status, loadChats: chats.loadMore,
    openChat: (chatId: Id<'workflowBuilds'>) => void guard(async () => { await openChat({ workspaceId, workflowId, chatId }); setView('chat'); }),
  };
}

/** Streamed text, smoothed so it reads as it arrives rather than in bursts. */
export function useStreamedText(text: string, streaming: boolean) {
  const [shown] = useSmoothText(text, { startStreaming: streaming });
  return shown;
}

/**
 * Keeps the conversation scrolled to the newest words as they stream in, unless the person scrolled up to read something
 * earlier. It follows the panel's own changes, so smoothed text that is still appearing is followed too.
 */
export function useStickToBottom() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let stuck = true;
    const onScroll = () => { stuck = element.scrollHeight - element.scrollTop - element.clientHeight < 48; };
    const follow = new MutationObserver(() => { if (stuck) element.scrollTop = element.scrollHeight; });
    element.addEventListener('scroll', onScroll, { passive: true });
    follow.observe(element, { childList: true, subtree: true, characterData: true });
    element.scrollTop = element.scrollHeight;
    return () => { element.removeEventListener('scroll', onScroll); follow.disconnect(); };
  }, []);
  return ref;
}
