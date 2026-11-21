import { describe, expect, it } from 'vitest';
import { createEditorStore, isDirty, toDefinition } from '../apps/web/src/features/workflows/store/editor-store';
import { defaultNodeSettings, sameDefinition, workflowDefinition, type WorkflowDefinition } from '../packages/core/index';

function editor() {
  let time = 1_000_000;
  const store = createEditorStore({ now: () => time });
  const tick = (ms: number) => { time += ms; };
  const { actions } = store.getState();
  const definition: WorkflowDefinition = { version: 1, nodes: [
    { id: 'n1', type: 'trigger.claim_false', position: { x: 0, y: 0 }, settings: defaultNodeSettings('trigger.claim_false') },
  ], edges: [] };
  actions.load(definition, 'Fixture', 3);
  return { store, actions, tick, state: () => store.getState() };
}

describe('sticky notes', () => {
  it('adds, writes, resizes, moves and deletes a note, each as one undo step, and saves it with the workflow', () => {
    const { actions, state, tick } = editor();
    const id = actions.addNote({ x: 40, y: -200 })!;
    expect(id).toBe('note-1');
    expect(state().graph.notes).toEqual([{ id, position: { x: 40, y: -200 }, size: { width: 280, height: 170 }, text: '' }]);
    expect(state().selection.nodes).toEqual([id]);
    // Typing is one undo step until a pause.
    actions.updateNote(id, 'Ships');
    tick(200);
    actions.updateNote(id, 'Ships **on Fridays**');
    expect(state().past).toHaveLength(2);
    // A resize is one undo step however many sizes it passes through, and stays within limits.
    actions.beginDrag();
    actions.resizeNote(id, { width: 400, height: 260 });
    actions.resizeNote(id, { width: 2000, height: 20 });
    actions.endDrag();
    expect(state().graph.notes[0].size).toEqual({ width: 1200, height: 80 });
    expect(state().past).toHaveLength(3);
    actions.nudge(10, 0);
    expect(state().graph.notes[0].position).toEqual({ x: 50, y: -200 });
    // Notes go with the workflow when it's saved, and don't count as a change Ask Reno would trip over.
    expect(toDefinition(state().graph).notes).toEqual([expect.objectContaining({ id, text: 'Ships **on Fridays**' })]);
    expect(workflowDefinition.safeParse(toDefinition(state().graph)).success).toBe(true);
    expect(sameDefinition(toDefinition(state().graph), { ...toDefinition(state().graph), notes: undefined })).toBe(true);
    // Applying a draft replaces the steps, never your notes.
    actions.replaceGraph({ version: 1, nodes: [], edges: [] });
    expect(state().graph.notes).toHaveLength(1);
    actions.select({ nodes: [id] });
    actions.removeSelected();
    expect(state().graph.notes).toEqual([]);
    actions.undo();
    expect(state().graph.notes).toHaveLength(1);
  });

  it('loads a saved workflow’s notes and stops at the note limit', () => {
    const { actions, state } = editor();
    actions.load({ version: 1, nodes: [], edges: [], notes: [{ id: 'note-7', position: { x: 0, y: 0 }, size: { width: 300, height: 120 }, text: 'Read me' }] }, 'Noted', 4);
    expect(state().graph.notes).toHaveLength(1);
    expect(actions.addNote({ x: 0, y: 200 })).toBe('note-8');
    for (let index = 0; index < 28; index++) actions.addNote({ x: 0, y: 400 + index * 10 });
    expect(state().graph.notes).toHaveLength(30);
    expect(actions.addNote({ x: 0, y: 0 })).toBeUndefined();
  });
});

describe('workflow editor store', () => {
  it('adds steps after the selected one, connected, and undoes and redoes every change', () => {
    const { actions, state } = editor();
    const slack = actions.addNode('act.slack', undefined, { source: 'n1', sourceHandle: 'main' });
    expect(slack).toBe('n2');
    expect(state().graph.nodes[1].position).toEqual({ x: 260, y: 0 });
    expect(state().graph.edges).toEqual([{ id: 'n1:main:n2', source: 'n1', sourceHandle: 'main', target: 'n2' }]);
    expect(state().selection).toEqual({ nodes: ['n2'], edges: [] });
    actions.removeSelected();
    expect(state().graph.nodes).toHaveLength(1);
    expect(state().graph.edges).toHaveLength(0);
    actions.undo();
    expect(state().graph.edges).toHaveLength(1);
    actions.undo();
    expect(state().graph.nodes).toHaveLength(1);
    expect(isDirty(state())).toBe(false);
    actions.redo();
    actions.redo();
    expect(state().graph.nodes).toHaveLength(1);
    expect(state().future).toHaveLength(0);
    expect(isDirty(state())).toBe(true);
  });

  it('puts the step added from each output level with that output, and moves it down when the spot is taken', () => {
    const { actions, state } = editor();
    const check = actions.addNode('ev.pull_request', undefined, { source: 'n1', sourceHandle: 'main' });
    const position = (id: string) => state().graph.nodes.find((node) => node.id === id)?.position;
    // Four outputs (Open, Merged, Closed, Can't tell): the steps after them fan out from top to bottom.
    const open = actions.addNode('act.mark', undefined, { source: check, sourceHandle: 'open' });
    const unknown = actions.addNode('act.mark', undefined, { source: check, sourceHandle: 'unknown' });
    expect([position(open), position(unknown)]).toEqual([{ x: 520, y: -255 }, { x: 520, y: 255 }]);
    // Something already sits level with "Closed" (85), and the step after "Can't tell" is just below (255), so it goes under both.
    actions.addNode('act.email', { x: 520, y: 85 });
    const closed = actions.addNode('act.mark', undefined, { source: check, sourceHandle: 'closed' });
    expect(position(closed)).toEqual({ x: 520, y: 365 });
    expect(state().graph.edges.filter((edge) => edge.source === check).map((edge) => edge.sourceHandle)).toEqual(['open', 'unknown', 'closed']);
  });

  it('keeps the graph valid: only real outputs, no input into the trigger, no loops, no duplicates', () => {
    const { actions, state } = editor();
    actions.addNode('logic.if', undefined, { source: 'n1', sourceHandle: 'main' });
    actions.addNode('act.mark', { x: 600, y: 0 });
    expect(actions.connect({ source: 'n2', sourceHandle: 'true', target: 'n3' })).toEqual({ ok: true });
    expect(actions.connect({ source: 'n2', sourceHandle: 'true', target: 'n3' })).toMatchObject({ ok: false });
    expect(actions.connect({ source: 'n3', sourceHandle: 'main', target: 'n2' })).toEqual({ ok: false, reason: 'That would make a loop. Workflows run in one direction.' });
    expect(actions.connect({ source: 'n3', sourceHandle: 'main', target: 'n1' })).toEqual({ ok: false, reason: 'Nothing can run before the trigger.' });
    expect(actions.connect({ source: 'n2', sourceHandle: 'main', target: 'n3' })).toEqual({ ok: false, reason: 'Connect from one of the step’s outputs.' });
    expect(workflowDefinition.safeParse(toDefinition(state().graph)).success).toBe(true);
  });

  it('makes one drag one undo step, and coalesces typing and nudges', () => {
    const { actions, state, tick } = editor();
    actions.addNode('act.mark', { x: 300, y: 0 });
    const before = state().past.length;
    actions.select({ nodes: ['n2'] });
    actions.beginDrag();
    for (let x = 310; x <= 400; x += 10) actions.dragTo([{ id: 'n2', x, y: 0 }]);
    actions.endDrag();
    expect(state().past.length).toBe(before + 1);
    actions.undo();
    expect(state().graph.nodes[1].position).toEqual({ x: 300, y: 0 });
    actions.redo();

    actions.beginDrag();
    actions.endDrag();
    expect(state().past.length).toBe(before + 1);

    const settings = defaultNodeSettings('act.mark');
    actions.updateSettings('n2', { ...settings, as: 'reviewed' }, 'as');
    tick(300);
    actions.updateSettings('n2', { ...settings, as: 'attention' }, 'as');
    expect(state().past.length).toBe(before + 2);
    tick(2_000);
    actions.updateSettings('n2', { ...settings, as: 'reviewed' }, 'as');
    expect(state().past.length).toBe(before + 3);

    actions.nudge(10, 0);
    actions.nudge(10, 0);
    expect(state().past.length).toBe(before + 4);
    expect(state().graph.nodes[1].position.x).toBe(420);
  });

  it('pastes copies with new IDs and their own connections, never a second trigger', () => {
    const { actions, state } = editor();
    actions.addNode('act.mark', undefined, { source: 'n1', sourceHandle: 'main' });
    actions.selectAll();
    const copied = actions.copy()!;
    expect(copied.nodes.map(({ id }) => id)).toEqual(['n1', 'n2']);
    expect(actions.paste(copied)).toEqual({ pasted: 1, skippedTrigger: true });
    expect(state().graph.nodes.map(({ id }) => id)).toEqual(['n1', 'n2', 'n3']);
    expect(state().graph.nodes[2].position).toEqual({ x: 300, y: 40 });
    actions.select({ nodes: ['n2', 'n3'] });
    const pair = actions.copy()!;
    actions.connect({ source: 'n2', sourceHandle: 'main', target: 'n3' });
    actions.select({ nodes: ['n2', 'n3'] });
    const linked = actions.copy()!;
    expect(linked.edges).toHaveLength(1);
    actions.paste(linked, { x: 1_000, y: 1_000 });
    expect(state().graph.edges.at(-1)).toMatchObject({ source: 'n4', target: 'n5' });
    expect(pair.edges).toHaveLength(0);
  });

  it('counts undoing back to the saved graph as unchanged, and a rename as a change', () => {
    const { actions, state } = editor();
    actions.addNode('act.email');
    expect(isDirty(state())).toBe(true);
    actions.markSaved(state().graph, state().name, 4);
    expect(isDirty(state())).toBe(false);
    actions.setName('Renamed');
    expect(isDirty(state())).toBe(true);
    actions.setName('Fixture');
    expect(isDirty(state())).toBe(false);
  });
});

describe('tidy up, applying a draft, and default settings', () => {
  it('tidies every step in one undo step, and does nothing when it’s already tidy', () => {
    const { actions, state } = editor();
    actions.addNode('act.mark', { x: 999, y: -40 }, { source: 'n1', sourceHandle: 'main' });
    actions.addNode('act.email', { x: 13, y: 777 }, { source: 'n2', sourceHandle: 'main' });
    const before = state().past.length;
    expect(actions.tidy()).toBe(true);
    expect(state().graph.nodes.map(({ position }) => position)).toEqual([{ x: 80, y: 200 }, { x: 340, y: 200 }, { x: 600, y: 200 }]);
    expect(state().past.length).toBe(before + 1);
    expect(actions.tidy()).toBe(false);
    actions.undo();
    expect(state().graph.nodes[1].position).toEqual({ x: 999, y: -40 });
  });

  it('replaces the workflow with a draft in one undo step', () => {
    const { actions, state } = editor();
    actions.addNode('act.mark', undefined, { source: 'n1', sourceHandle: 'main' });
    const draft = { version: 1 as const, nodes: [
      { id: 'n1', type: 'trigger.action' as const, position: { x: 80, y: 200 }, settings: defaultNodeSettings('trigger.action') },
      { id: 'n2', type: 'act.email' as const, position: { x: 340, y: 200 }, settings: defaultNodeSettings('act.email') },
    ], edges: [{ id: 'e1', source: 'n1', sourceHandle: 'main', target: 'n2' }] };
    actions.replaceGraph(draft);
    expect(state().graph.nodes.map(({ type }) => type)).toEqual(['trigger.action', 'act.email']);
    actions.undo();
    expect(state().graph.nodes.map(({ type }) => type)).toEqual(['trigger.claim_false', 'act.mark']);
  });

  it('starts a new step with the settings it’s given, such as the default Slack destination', () => {
    const { actions, state } = editor();
    const to = { kind: 'channel' as const, id: 'C0FIXTURE1', name: '#agent-alerts' };
    const id = actions.addNode('act.slack', undefined, { source: 'n1', sourceHandle: 'main' }, { to });
    expect(state().graph.nodes.find((node) => node.id === id)?.settings).toMatchObject({ to, quietHours: 'wait', format: 'detailed' });
  });
});
