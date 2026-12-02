import { describe, expect, it } from 'vitest';
import {
  applyDraftOp, approvedFirst, sameDefinition, canConnect, checkWorkflow, describeDraft, extractLinearIssueKeys, fieldsFor, fillMessage, formatSessionDuration, messageProblem, nodeCatalog, parseCodeowners, tidyLayout, defaultNodeSettings, defaultSettings, eventKey, eventTopic, evaluateCondition, executionOrder, flagLabel,
  flagReasons, isSensitive, nextScheduledRun, nodeTypes, notificationWorkflows, parseDefinition, quietHours, templateGroups, triggerMatches, webhookUrlProblem, withoutLegacyNotifications,
  workflowDefinition, workflowFacts, workflowTemplates, zonedInstant, type Action, type ConditionRule, type NodeType, type ReadinessContext,
  type DraftOp, type WorkflowDefinition, type WorkflowFacts, type WorkflowNode,
} from './index';

const node = (id: string, type: NodeType, settings: object = {}, position = { x: 0, y: 0 }) =>
  ({ id, type, position, settings: { ...defaultNodeSettings(type), ...settings } }) as WorkflowNode;
const edge = (source: string, target: string, sourceHandle = 'main') => ({ id: `${source}-${sourceHandle}-${target}`, source, sourceHandle, target });
const graph = (nodes: WorkflowNode[], edges: ReturnType<typeof edge>[] = []): WorkflowDefinition => ({ version: 1, nodes, edges });
const everything: ReadinessContext = { connected: new Set(['slack', 'github', 'linear', 'sentry', 'vercel']), email: true, slackTeam: 'T0FIXTURE' };
const slackTo = { kind: 'dm' as const, id: 'U0FIXTURE1', name: 'Sample Person', team: 'T0FIXTURE' };

describe('workflow schema', () => {
  it.each(nodeTypes)('gives %s complete default settings that validate', (type) => {
    expect(workflowDefinition.safeParse(graph([node('a', type)])).success).toBe(true);
  });

  it('rejects unknown node types and settings that don’t fit', () => {
    expect(parseDefinition({ version: 1, nodes: [{ id: 'a', type: 'ai.draft', position: { x: 0, y: 0 }, settings: {} }], edges: [] }).ok).toBe(false);
    expect(parseDefinition(graph([node('a', 'logic.wait', { amount: 0 })])).ok).toBe(false);
    expect(parseDefinition(graph([node('a', 'act.slack', { to: { kind: 'dm', id: 'not-an-id', name: 'x' } })])).ok).toBe(false);
  });

  it('rejects graphs that break the connection rules, with a plain reason', () => {
    const steps = [node('t', 'trigger.action'), node('a', 'act.mark'), node('b', 'act.mark')];
    expect(parseDefinition(graph(steps, [edge('t', 'a'), edge('a', 'b'), edge('b', 'a')]))).toEqual({ ok: false, message: 'That would make a loop. Workflows run in one direction.' });
    expect(parseDefinition(graph(steps, [edge('a', 't')]))).toMatchObject({ ok: false, message: 'Nothing can run before the trigger.' });
    expect(parseDefinition(graph(steps, [edge('t', 'a', 'true')]))).toMatchObject({ ok: false, message: 'Connect from one of the step’s outputs.' });
    expect(parseDefinition(graph([...steps, node('t2', 'trigger.schedule')]))).toMatchObject({ ok: false, message: 'A workflow has one trigger.' });
    expect(parseDefinition(graph([node('a', 'act.mark'), node('a', 'act.mark')]))).toMatchObject({ ok: false, message: 'Two steps share an ID.' });
    expect(parseDefinition(graph(steps, [edge('t', 'a'), edge('t', 'a')]))).toMatchObject({ ok: false });
  });

  it('keys events so each workflow runs once per event, and repeats of a statement share one message', () => {
    const claim = { type: 'claim' as const, actionId: 'a1', claimId: 'a1#0', state: 'false' as const, topic: 'share' };
    expect(eventKey(claim)).toBe('claim:a1#0:false');
    expect(eventKey({ ...claim, state: 'broke_later' })).not.toBe(eventKey(claim));
    expect(eventTopic(claim)).toBe(eventTopic({ ...claim, actionId: 'a2', claimId: 'a2#0' }));
    expect(eventKey({ type: 'session', sessionId: 's1' })).toBe('session:s1');
  });
});

describe('connection rules', () => {
  const current = graph([node('t', 'trigger.claim_false'), node('if', 'logic.if'), node('a', 'act.mark'), node('b', 'act.slack')],
    [edge('t', 'if'), edge('if', 'a', 'true')]);
  it('allows an output to a step’s input, including fan-out and converging branches', () => {
    expect(canConnect(current, { source: 'if', sourceHandle: 'false', target: 'a' })).toEqual({ ok: true });
    expect(canConnect(current, { source: 'if', sourceHandle: 'true', target: 'b' })).toEqual({ ok: true });
  });
  it.each([
    [{ source: 'a', sourceHandle: 'main', target: 'a' }, 'A step can’t connect to itself.'],
    [{ source: 'a', sourceHandle: 'main', target: 't' }, 'Nothing can run before the trigger.'],
    [{ source: 'a', sourceHandle: 'main', target: 'if' }, 'That would make a loop. Workflows run in one direction.'],
    [{ source: 'if', sourceHandle: 'true', target: 'a' }, 'These steps are already connected.'],
    [{ source: 'if', sourceHandle: 'maybe', target: 'b' }, 'Connect from one of the step’s outputs.'],
    [{ source: 'gone', sourceHandle: 'main', target: 'b' }, 'Both steps must be on the canvas.'],
  ])('refuses %o', (connection, reason) => expect(canConnect(current, connection)).toEqual({ ok: false, reason }));
});

describe('execution order', () => {
  it('runs reachable steps once, top to bottom, with waits after their siblings', () => {
    const steps = graph([
      node('t', 'trigger.action', {}, { x: 0, y: 100 }),
      node('wait', 'logic.wait', {}, { x: 200, y: 0 }),
      node('late', 'act.slack', {}, { x: 400, y: 0 }),
      node('now', 'act.mark', {}, { x: 200, y: 200 }),
      node('after', 'act.email', {}, { x: 400, y: 200 }),
      node('both', 'act.mark', {}, { x: 600, y: 100 }),
      node('loose', 'act.mark', {}, { x: 0, y: 400 }),
    ], [edge('t', 'wait'), edge('t', 'now'), edge('wait', 'late'), edge('now', 'after'), edge('late', 'both'), edge('after', 'both')]);
    expect(executionOrder(steps).map(({ id }) => id)).toEqual(['t', 'now', 'after', 'wait', 'late', 'both']);
  });
});

describe('readiness', () => {
  it('asks for a trigger, a first step and connected steps', () => {
    expect(checkWorkflow(graph([]), everything)).toEqual([{ message: 'Add a trigger. It decides when the workflow runs.' }]);
    const issues = checkWorkflow(graph([node('t', 'trigger.action'), node('a', 'act.mark')]), everything);
    expect(issues).toEqual([
      { nodeId: 't', message: 'Add a step after the trigger.' },
      { nodeId: 'a', message: 'Connect this step to the workflow, or delete it.' },
    ]);
  });

  it('names missing integrations and blanks on the step', () => {
    const steps = graph([node('t', 'trigger.action'), node('s', 'act.slack'), node('ci', 'ev.ci'), node('m', 'act.email')],
      [edge('t', 's'), edge('s', 'ci'), edge('ci', 'm', 'failed')]);
    expect(checkWorkflow(steps, { connected: new Set(), email: false })).toEqual([
      { nodeId: 's', message: 'Connect Slack to use this.' },
      { nodeId: 's', field: 'to', message: 'Choose where to send the message.' },
      { nodeId: 'ci', message: 'Connect GitHub to use this.' },
      { nodeId: 'm', message: 'Connect Email to use this.' },
    ]);
    const otherTeam = graph([node('t', 'trigger.action'), node('s', 'act.slack', { to: { ...slackTo, team: 'T0OTHER' } })], [edge('t', 's')]);
    expect(checkWorkflow(otherTeam, everything)).toEqual([{ nodeId: 's', field: 'to', message: 'Slack was reconnected to another workspace. Choose the destination again.' }]);
  });

  it('keeps steps to what the trigger carries', () => {
    const schedule = graph([node('t', 'trigger.schedule'), node('m', 'act.mark'), node('if', 'logic.if', { condition: { match: 'all', rules: [{ field: 'claim_state', op: 'is', values: ['false'] }] } })],
      [edge('t', 'm'), edge('m', 'if')]);
    expect(checkWorkflow(schedule, everything).map(({ message }) => message)).toEqual([
      'This step needs a captured action, and this workflow’s trigger doesn’t have one.',
      'A rule checks something this workflow’s trigger doesn’t have.',
    ]);
  });

  it('asks for Slack channels again after Slack moves to another workspace', () => {
    const filter = (team: string) => graph([node('t', 'trigger.action'), node('f', 'logic.filter', { condition: { match: 'all',
      rules: [{ field: 'slack_channel', op: 'is', values: [{ id: 'C0CUSTOMER1', name: '#acme-customers', team }] }] } })], [edge('t', 'f')]);
    expect(checkWorkflow(filter('T0FIXTURE'), everything)).toEqual([]);
    expect(checkWorkflow(filter('T0ELSEWHERE'), everything)).toEqual([
      { nodeId: 'f', field: 'condition', message: 'Slack was reconnected to another workspace. Choose the channels and people again.' },
    ]);
  });

  it('lets Undo and corrections run only on confirmed false claims, after opting in', () => {
    const unsure = graph([node('t', 'trigger.claim_unsure'), node('u', 'act.undo', { optIn: true })], [edge('t', 'u')]);
    expect(checkWorkflow(unsure, everything)).toEqual([{ nodeId: 'u', message: 'This step only runs on claims that didn’t match when sent. Start the workflow with “Claim didn’t match”.' }]);
    const notOptedIn = graph([node('t', 'trigger.claim_false'), node('u', 'act.undo'), node('c', 'act.correction')], [edge('t', 'u'), edge('u', 'c')]);
    expect(checkWorkflow(notOptedIn, everything).map(({ field }) => field)).toEqual(['optIn', 'optIn']);
    const nothing = graph([node('t', 'trigger.claim_false'), node('u', 'act.undo', { optIn: true, comments: false })], [edge('t', 'u')]);
    expect(checkWorkflow(nothing, everything)).toEqual([{ nodeId: 'u', field: 'comments', message: 'Choose what Reno may undo.' }]);
    expect(checkWorkflow(graph([node('t', 'trigger.claim_false'), node('u', 'act.undo', { optIn: true })], [edge('t', 'u')]), { connected: new Set(['slack']), email: true }))
      .toEqual([{ nodeId: 'u', message: 'Connect GitHub or Linear, or add your Slack account, to use this.' }]);
    // Deleting Slack messages needs your own Slack account; with it, Slack alone is enough for Undo.
    const slackOnly = graph([node('t', 'trigger.claim_false'), node('u', 'act.undo', { optIn: true, comments: false, slackMessages: true })], [edge('t', 'u')]);
    expect(checkWorkflow(slackOnly, { ...everything, slackAccount: false })).toEqual([{ nodeId: 'u', field: 'slackMessages',
      message: 'Add your Slack account in Settings → Integrations → Slack so Reno can delete messages the agent sent as you.' }]);
    expect(checkWorkflow(slackOnly, { connected: new Set(['slack']), email: true, slackAccount: true })).toEqual([]);
  });

  it('needs no opt-in for a change you approve each time, unless another way skips the question', () => {
    const steps = [node('t', 'trigger.claim_false'), node('ask', 'logic.approval'), node('u', 'act.undo')];
    const gated = graph(steps, [edge('t', 'ask'), edge('ask', 'u', 'approved')]);
    expect(approvedFirst(gated, 'u')).toBe(true);
    expect(checkWorkflow(gated, everything)).toEqual([]);
    const declinedToo = graph(steps, [edge('t', 'ask'), edge('ask', 'u', 'approved'), edge('ask', 'u', 'declined')]);
    expect(approvedFirst(declinedToo, 'u')).toBe(false);
    expect(checkWorkflow(declinedToo, everything).map(({ field }) => field)).toEqual(['optIn']);
    const around = graph([...steps, node('m', 'act.mark')], [edge('t', 'ask'), edge('ask', 'u', 'approved'), edge('t', 'm'), edge('m', 'u')]);
    expect(approvedFirst(around, 'u')).toBe(false);
  });

  it('lets nothing follow Stop', () => {
    const stop = graph([node('t', 'trigger.action'), node('s', 'logic.stop'), node('m', 'act.mark')], [edge('t', 's')]);
    expect(canConnect(stop, { source: 's', sourceHandle: 'main', target: 'm' }).ok).toBe(false);
    expect(checkWorkflow(stop, everything)).toEqual([{ nodeId: 'm', message: 'Connect this step to the workflow, or delete it.' }]);
  });

  it('limits waits to seven days', () => {
    const long = graph([node('t', 'trigger.action'), node('w', 'logic.wait', { amount: 8, unit: 'days' })], [edge('t', 'w')]);
    expect(checkWorkflow(long, everything)).toEqual([{ nodeId: 'w', field: 'amount', message: 'Wait at most 7 days.' }]);
  });

  /** What a person picks or types for each kind of rule. */
  const picked: Partial<Record<ConditionRule['field'], unknown[]>> = {
    repository: ['acme/web'], slack_channel: [{ id: 'C0CUSTOMER1', name: '#acme-customers', team: 'T0FIXTURE' }],
  };
  /** A template with its blanks filled in the way a person would. */
  const fill = (definition: WorkflowDefinition): WorkflowDefinition => ({ ...definition, nodes: definition.nodes.map((step) => {
    switch (step.type) {
      case 'act.slack': return { ...step, settings: { ...step.settings, to: slackTo } };
      case 'act.webhook': return { ...step, settings: { ...step.settings, url: 'https://hooks.example.com/reno' } };
      case 'act.github_request_review': return step.settings.useCodeowners || step.settings.reviewers.length || step.settings.teamReviewers.length
        ? step : { ...step, settings: { ...step.settings, reviewers: ['alice'] } };
      case 'act.undo': return { ...step, settings: { ...step.settings, optIn: true } };
      case 'act.correction': return { ...step, settings: { ...step.settings, optIn: true } };
      case 'logic.if': case 'logic.filter': return { ...step, settings: { condition: { ...step.settings.condition,
        rules: step.settings.condition.rules.map((rule) => 'values' in rule && !rule.values.length ? { ...rule, values: picked[rule.field] } as ConditionRule : rule) } } };
      default: return step;
    }
  }) });

  it.each(workflowTemplates.map((template) => [template.id, template] as const))('template %s is valid, readable, and only asks for real blanks', (_, template) => {
    const definition = template.build({ timeZone: 'Europe/Berlin' });
    expect(parseDefinition(definition)).toMatchObject({ ok: true });
    expect(templateGroups).toContain(template.group);
    // Every step is on the path from the trigger, and no two steps overlap on the canvas.
    expect(executionOrder(definition).map(({ id }) => id).sort()).toEqual(definition.nodes.map(({ id }) => id).sort());
    for (const [index, a] of definition.nodes.entries()) {
      for (const b of definition.nodes.slice(index + 1)) {
        expect(Math.abs(a.position.x - b.position.x) >= 200 || Math.abs(a.position.y - b.position.y) >= 160, `${template.id}: ${a.id} overlaps ${b.id}`).toBe(true);
      }
    }
    // Each template explains itself in a sticky note above its steps, without covering any of them.
    const [note] = definition.notes ?? [];
    expect(note.text).toContain(template.name);
    expect(note.text).toContain(template.description);
    expect(note.position.y + note.size.height).toBeLessThanOrEqual(Math.min(...definition.nodes.map(({ position }) => position.y)) - 40);
    // Before filling in, the only problems are what the person must choose: destinations, values, opting in.
    expect(checkWorkflow(definition, everything).every(({ field }) => field === 'to' || field === 'optIn' || field === 'condition' || field === 'url' || field === 'reviewers'), template.id).toBe(true);
    expect(checkWorkflow(fill(definition), everything), template.id).toEqual([]);
    // Steps that change things on their own are only in Auto-fix templates, which start from confirmed false claims.
    if (definition.nodes.some(({ type }) => isSensitive(type))) {
      expect(template.group).toBe('Auto-fix');
      expect(definition.nodes.find(({ type }) => type === 'trigger.claim_false')?.settings).toEqual({ alsoWhenItBreaks: false });
    }
  });

  it('gives templates unique ids and names, and builds schedules in your time zone', () => {
    expect(new Set(workflowTemplates.map(({ id }) => id)).size).toBe(workflowTemplates.length);
    expect(new Set(workflowTemplates.map(({ name }) => name)).size).toBe(workflowTemplates.length);
    for (const template of workflowTemplates) {
      const schedule = template.build({ timeZone: 'Asia/Tokyo' }).nodes.find(({ type }) => type === 'trigger.schedule');
      if (schedule) expect(schedule.settings, template.id).toMatchObject({ timeZone: 'Asia/Tokyo' });
    }
  });
});

describe('conditions and triggers', () => {
  const facts: WorkflowFacts = { app: 'github', category: 'github_comment', result: 'ok', agent: 'claude', repositories: ['acme/web'], claimState: 'false', failedChecks: ['pr.merged'], needsAttention: true, quietHours: false };
  it('matches all or any rules, case-insensitively for repositories', () => {
    const rules: ConditionRule[] = [{ field: 'app', op: 'is', values: ['github'] }, { field: 'repository', op: 'is', values: ['Acme/Web'] }];
    expect(evaluateCondition({ match: 'all', rules: [...rules] }, facts)).toBe(true);
    expect(evaluateCondition({ match: 'all', rules: [...rules, { field: 'quiet_hours', op: 'is' }] }, facts)).toBe(false);
    expect(evaluateCondition({ match: 'any', rules: [...rules, { field: 'quiet_hours', op: 'is' }] }, facts)).toBe(true);
    expect(evaluateCondition({ match: 'all', rules: [{ field: 'failed_check', op: 'is_not', values: ['pr.ci_passed'] }] }, facts)).toBe(true);
  });
  it('never matches a rule about something the event doesn’t carry', () => {
    const scheduled: WorkflowFacts = { quietHours: true };
    expect(evaluateCondition({ match: 'all', rules: [{ field: 'app', op: 'is_not', values: ['slack'] }] }, scheduled)).toBe(false);
    expect(evaluateCondition({ match: 'all', rules: [{ field: 'needs_attention', op: 'is_not' }] }, scheduled)).toBe(false);
    expect(evaluateCondition({ match: 'all', rules: [{ field: 'quiet_hours', op: 'is' }] }, scheduled)).toBe(true);
  });
  it('builds facts from an item and its claim', () => {
    const item = { app: 'github', type: 'add_issue_comment', title: 'Commented', destination: 'PR #4', result: 'ok', refs: { repo: 'Acme/Web' }, claimState: 'false' } as Action;
    expect(workflowFacts({ item, claim: { state: 'false', checks: [{ name: 'pr.merged', state: 'fails' }, { name: 'pr.exists', state: 'holds' }] }, quiet: false }))
      .toMatchObject({ app: 'github', category: 'github_comment', agent: 'claude', repositories: ['acme/web'], needsAttention: true, failedChecks: ['pr.merged'] });
  });
  it('takes repositories from the claim too, and knows whether you reviewed the item', () => {
    const message = { app: 'slack', type: 'send_message', title: 'Sent a Slack message', destination: '#eng', result: 'ok', refs: { channel: 'C0FIXTURE1' }, claimState: 'false' } as Action;
    const claim = { state: 'false' as const, checks: [{ name: 'pr.merged', state: 'fails' as const, args: { repo: 'Acme/API' } }, { name: 'issue.done', state: 'holds' as const, args: {} }] };
    const facts = workflowFacts({ item: message, claim, quiet: false });
    expect(facts).toMatchObject({ repositories: ['acme/api'], reviewed: false });
    const repository = (op: 'is' | 'is_not', values: string[]): ConditionRule => ({ field: 'repository', op, values });
    expect(evaluateCondition({ match: 'all', rules: [repository('is', ['acme/api'])] }, facts)).toBe(true);
    expect(evaluateCondition({ match: 'all', rules: [repository('is_not', ['acme/api'])] }, facts)).toBe(false);
    // A message about no repository at all matches neither "is" nor "isn't": Reno can't tell.
    const plain = workflowFacts({ item: message, quiet: false });
    expect(evaluateCondition({ match: 'all', rules: [repository('is_not', ['acme/api'])] }, plain)).toBe(false);
    const reviewed = workflowFacts({ item: { ...message, reviewed: true }, claim, quiet: false });
    expect(evaluateCondition({ match: 'all', rules: [{ field: 'reviewed', op: 'is' }] }, reviewed)).toBe(true);
    expect(evaluateCondition({ match: 'all', rules: [{ field: 'reviewed', op: 'is_not' }] }, reviewed)).toBe(false);
    expect(evaluateCondition({ match: 'all', rules: [{ field: 'reviewed', op: 'is_not' }] }, { quietHours: false })).toBe(false);
  });

  describe('where the agent acted and what it wrote', () => {
    const matches = (rule: ConditionRule, item: Partial<Action>) =>
      evaluateCondition({ match: 'all', rules: [rule] }, workflowFacts({ item: { result: 'ok', type: 'message', title: 'x', destination: '', refs: {}, ...item } as Action, quiet: false }));
    const slack = (refs: Action['refs'], fields: Partial<Action> = {}): Partial<Action> => ({ app: 'slack', type: 'message', refs, ...fields });
    const customers = { id: 'C0CUSTOMER1', name: '#acme-customers', team: 'T0FIXTURE' };
    const channel = (op: 'is' | 'is_not'): ConditionRule => ({ field: 'slack_channel', op, values: [customers] });

    it('matches a Slack channel by its ID, so a rename doesn’t matter', () => {
      expect(matches(channel('is'), slack({ channel: 'C0CUSTOMER1' }, { slackNames: { channel: '#renamed', people: [] } }))).toBe(true);
      expect(matches(channel('is'), slack({ channel: 'C0ENGINEER1' }, { destination: '#acme-customers' }))).toBe(false);
      expect(matches(channel('is_not'), slack({ channel: 'C0ENGINEER1' }))).toBe(true);
    });
    it('falls back to the channel name only when the capture has no ID', () => {
      expect(matches(channel('is'), slack({ channel: 'acme-customers' }, { result: 'error' }))).toBe(true);
      expect(matches(channel('is'), slack({}, { destination: '#Acme-Customers' }))).toBe(true);
      expect(matches(channel('is_not'), slack({}, { destination: '#eng' }))).toBe(true);
    });
    it('says nothing about a channel it can’t place, and a DM is in no channel', () => {
      expect(matches(channel('is'), slack({}))).toBe(false);
      expect(matches(channel('is_not'), slack({}))).toBe(false);
      expect(matches(channel('is_not'), { app: 'github', refs: { repo: 'acme/web' } })).toBe(false);
      expect(matches(channel('is_not'), slack({ channel: 'U0SAMPLE01' }))).toBe(true);
    });
    it('knows a direct message only from what the capture shows', () => {
      const dm = (op: 'is' | 'is_not'): ConditionRule => ({ field: 'slack_dm', op });
      expect(matches(dm('is'), slack({ channel: 'D0SAMPLE01' }))).toBe(true);
      expect(matches(dm('is'), slack({ channel: 'U0SAMPLE01' }))).toBe(true);
      expect(matches(dm('is'), slack({ channel: 'G0PRIVATE1' }, { slackNames: { channel: 'DM with Sample Person', people: [] } }))).toBe(true);
      expect(matches(dm('is'), slack({ channel: 'G0PRIVATE1' }, { slackNames: { channel: '#mpdm-sample--other-1', people: [] } }))).toBe(true);
      expect(matches(dm('is_not'), slack({ channel: 'C0ENGINEER1' }))).toBe(true);
      expect(matches(dm('is_not'), slack({ channel: 'G0PRIVATE1' }, { slackNames: { channel: '#secret', people: [] } }))).toBe(true);
      // A legacy private channel and a group DM share the G prefix: without a name, Reno can't tell.
      expect(matches(dm('is'), slack({ channel: 'G0PRIVATE1' }))).toBe(false);
      expect(matches(dm('is_not'), slack({ channel: 'G0PRIVATE1' }))).toBe(false);
      expect(matches(dm('is_not'), { app: 'github', refs: {} })).toBe(false);
    });
    it('matches people the agent @mentioned in Slack', () => {
      const mention = (op: 'is' | 'is_not'): ConditionRule => ({ field: 'slack_mention', op, values: [{ id: 'U0SAMPLE01', name: 'Sample Person' }] });
      expect(matches(mention('is'), slack({ channel: 'C0ENGINEER1' }, { content: 'Heads up <@U0SAMPLE01>, #42 is merged.' }))).toBe(true);
      expect(matches(mention('is'), slack({ channel: 'C0ENGINEER1' }, { content: 'Heads up <@U0OTHER001>.' }))).toBe(false);
      expect(matches(mention('is_not'), slack({ channel: 'C0ENGINEER1' }, { content: 'No mentions here.' }))).toBe(true);
      // Without the text, or outside Slack, Reno can't tell who was mentioned.
      expect(matches(mention('is_not'), slack({ channel: 'C0ENGINEER1' }))).toBe(false);
      expect(matches(mention('is_not'), { app: 'github', refs: {}, content: '@sample looks good' })).toBe(false);
    });
    it('matches whole words or phrases in what the agent wrote, ignoring capitals', () => {
      const text = (op: 'is' | 'is_not', values: string[]): ConditionRule => ({ field: 'text', op, values });
      const comment = (content?: string): Partial<Action> => ({ app: 'github', refs: { repo: 'acme/web' }, content });
      expect(matches(text('is', ['refund']), comment('We will issue a Refund!'))).toBe(true);
      expect(matches(text('is', ['refund']), comment('Already refunded.'))).toBe(false);
      expect(matches(text('is', ['no longer']), comment('This is no\nlonger needed.'))).toBe(true);
      expect(matches(text('is', ['c++']), comment('Rewritten in C++ today.'))).toBe(true);
      expect(matches(text('is', ['drop table']), { app: 'database', refs: {}, content: 'DROP TABLE users;' })).toBe(true);
      expect(matches(text('is_not', ['refund']), comment('All good.'))).toBe(true);
      expect(matches(text('is_not', ['refund']), comment())).toBe(false);
    });
    it('matches the branch a push went to, with * for any text', () => {
      const branch = (op: 'is' | 'is_not', values: string[]): ConditionRule => ({ field: 'branch', op, values });
      const push = (name?: string): Partial<Action> => ({ app: 'github', type: 'push', refs: { repo: 'acme/web', branch: name } });
      expect(matches(branch('is', ['main', 'release/*']), push('release/2.4'))).toBe(true);
      expect(matches(branch('is', ['main', 'release/*']), push('Main'))).toBe(true);
      expect(matches(branch('is', ['release/*']), push('pre-release/2.4'))).toBe(false);
      expect(matches(branch('is', ['feature.x']), push('featureyx'))).toBe(false);
      expect(matches(branch('is_not', ['main']), push())).toBe(false);
    });
    it('takes the GitHub organization from the repository', () => {
      const organization = (op: 'is' | 'is_not'): ConditionRule => ({ field: 'organization', op, values: ['Acme'] });
      expect(matches(organization('is'), { app: 'github', refs: { repo: 'acme/web' } })).toBe(true);
      expect(matches(organization('is_not'), { app: 'github', refs: { repo: 'other-org/sdk' } })).toBe(true);
      expect(matches(organization('is_not'), { app: 'slack', refs: { channel: 'C0ENGINEER1' } })).toBe(false);
    });
  });
  it.each([
    ['trigger.claim_false', {}, 'false', true], ['trigger.claim_false', {}, 'broke_later', true],
    ['trigger.claim_false', { alsoWhenItBreaks: false }, 'broke_later', false], ['trigger.claim_broke', {}, 'false', false],
    ['trigger.claim_unsure', { states: ['cant_tell'] }, 'partly', false], ['trigger.claim_unsure', {}, 'cant_tell', true],
  ] as const)('%s %o fires for %s: %s', (type, settings, state, fires) => {
    expect(triggerMatches(node('t', type, settings), { type: 'claim', actionId: 'a', claimId: 'a#0', state, topic: 'x' }, facts)).toBe(fires);
  });
  it('filters captured actions by app, category, agent and result', () => {
    const event = { type: 'action' as const, actionId: 'a' };
    expect(triggerMatches(node('t', 'trigger.action', { categories: ['github_force_push'] }), event, facts)).toBe(false);
    expect(triggerMatches(node('t', 'trigger.action', { apps: ['github'], agents: ['claude'] }), event, facts)).toBe(true);
    expect(triggerMatches(node('t', 'trigger.write_failed'), event, facts)).toBe(false);
    expect(triggerMatches(node('t', 'trigger.write_failed', { apps: ['github'] }), event, { ...facts, result: 'error' })).toBe(true);
    expect(triggerMatches(node('t', 'trigger.action'), { type: 'session', sessionId: 's' }, facts)).toBe(false);
  });
});

describe('time', () => {
  const at = (iso: string) => Date.parse(iso);
  it('knows when quiet hours end, across midnight', () => {
    const settings = { quietStart: '22:00', quietEnd: '08:00', timeZone: 'Europe/Berlin' };
    expect(quietHours(settings, at('2026-06-01T21:30:00Z'))).toEqual({ quiet: true, endsAt: at('2026-06-02T06:00:00Z') });
    expect(quietHours(settings, at('2026-06-02T03:00:00Z'))).toEqual({ quiet: true, endsAt: at('2026-06-02T06:00:00Z') });
    expect(quietHours(settings, at('2026-06-02T10:00:00Z'))).toEqual({ quiet: false });
    expect(quietHours({ ...settings, quietHoursEnabled: false }, at('2026-06-01T21:30:00Z'))).toEqual({ quiet: false });
  });
  it('schedules daily, weekday and weekly runs in the person’s time zone, through daylight saving', () => {
    const daily = { frequency: 'daily' as const, day: 1, time: '09:00', timeZone: 'America/New_York' };
    expect(nextScheduledRun(daily, at('2026-03-07T15:00:00Z'))).toBe(at('2026-03-08T13:00:00Z'));
    expect(nextScheduledRun(daily, at('2026-03-08T13:00:00Z'))).toBe(at('2026-03-09T13:00:00Z'));
    expect(nextScheduledRun({ ...daily, frequency: 'weekdays' }, at('2026-11-20T15:00:00Z'))).toBe(at('2026-11-23T14:00:00Z'));
    expect(nextScheduledRun({ ...daily, frequency: 'weekly', day: 3, timeZone: 'UTC' }, at('2026-11-19T00:00:00Z'))).toBe(at('2026-11-25T09:00:00Z'));
    expect(zonedInstant({ year: 2026, month: 3, day: 8, hour: 2, minute: 30 }, 'America/New_York')).toBe(at('2026-03-08T07:30:00Z'));
  });
});

describe('notification settings become workflows', () => {
  const dm = { ...defaultSettings, workflowsMigrated: undefined, slackUser: 'U0FIXTURE1', slackRecipientName: 'Sample Person' };
  const kinds = (settings: typeof dm) => notificationWorkflows(settings, 'T0FIXTURE').map(({ definition }) => definition.nodes.map(({ type }) => type).join(' → '));

  it('creates nothing when nothing was sent', () => {
    expect(notificationWorkflows({ ...defaultSettings, activityNotifications: 'all', summaries: true })).toEqual([]);
    expect(notificationWorkflows(dm)).toEqual([]);
  });
  it('keeps every alert the settings sent, to the same destination', () => {
    expect(kinds({ ...dm, activityNotifications: 'attention', summaries: true })).toEqual([
      'trigger.action → logic.filter → act.slack', 'trigger.claim_false → act.slack', 'trigger.sentry_returned → act.slack', 'trigger.session_ended → act.slack',
    ]);
    expect(kinds({ ...dm, activityNotifications: 'all' })[0]).toBe('trigger.action → act.slack');
    const [first] = notificationWorkflows({ ...dm, activityNotifications: 'all', slackChannel: { id: 'C0FIXTURE1', name: 'alerts', private: false } }, 'T0FIXTURE');
    expect(first.definition.nodes[1].settings).toMatchObject({ to: { kind: 'channel', id: 'C0FIXTURE1', name: '#alerts', team: 'T0FIXTURE' } });
    for (const workflow of notificationWorkflows({ ...dm, activityNotifications: 'attention', summaries: true }, 'T0FIXTURE')) {
      expect(checkWorkflow(workflow.definition, everything), workflow.name).toEqual([]);
    }
  });
  it('sends claim alerts during quiet hours unless urgent alerts were turned off', () => {
    const quiet = (urgentDuringQuiet?: boolean) => notificationWorkflows({ ...dm, activityNotifications: 'attention', urgentDuringQuiet })[1].definition.nodes[1].settings;
    expect(quiet()).toMatchObject({ quietHours: 'send', inThread: true });
    expect(quiet(false)).toMatchObject({ quietHours: 'wait' });
  });
  it('turns the old path off', () => {
    expect(withoutLegacyNotifications({ ...dm, activityNotifications: 'all', summaries: true, quietStart: '22:00' })).toMatchObject({
      activityNotifications: undefined, summaries: false, slackUser: '', workflowsMigrated: true, quietStart: '22:00',
    });
  });
});

describe('why an item was flagged', () => {
  const item = { app: 'github', type: 'force_push', title: 'Force-pushed', destination: 'acme/web', result: 'ok' } as Action;
  it('names the rule or workflow, most serious first', () => {
    const reasons = flagReasons({ ...item, claimState: 'false', reviewRequested: true, workflowFlag: { workflowId: 'w', name: 'Deploy check', at: 1 } });
    expect(reasons.map(flagLabel)).toEqual(['Flagged by: false claim', 'Capture rule: Branch force-pushed', 'Workflow: Deploy check']);
    expect(flagReasons({ ...item, reviewed: true, result: 'error' })).toEqual([]);
    // A false claim also sets claimAttention; that isn't the claim rule.
    expect(flagReasons({ ...item, claimState: 'broke_later', claimAttention: true }).map(flagLabel)).toEqual(['Flagged by: claim stopped holding']);
    expect(flagReasons({ ...item, claimState: 'true', claimAttention: true }).map(flagLabel)).toEqual(['Claim rule: review every claim']);
  });
});

describe('tidy up', () => {
  it('lays steps out left to right, branches level with their outputs, and the same way every time', () => {
    const steps = [
      node('t', 'trigger.claim_false', {}, { x: 500, y: 900 }), node('if', 'logic.if', {}, { x: 10, y: 10 }),
      node('yes', 'act.slack', {}, { x: 0, y: 0 }), node('no', 'act.email', {}, { x: 0, y: 0 }), node('both', 'act.mark', {}, { x: 0, y: 0 }),
      node('loose', 'act.mark', {}, { x: 3, y: 3 }),
    ];
    const definition = graph(steps, [edge('t', 'if'), edge('if', 'yes', 'true'), edge('if', 'no', 'false'), edge('yes', 'both'), edge('no', 'both')]);
    const positions = tidyLayout(definition);
    expect(Object.fromEntries(positions)).toEqual({
      t: { x: 80, y: 200 }, if: { x: 340, y: 200 }, yes: { x: 600, y: 115 }, no: { x: 600, y: 285 }, both: { x: 860, y: 200 },
      loose: { x: 80, y: 200 + Math.round(2 * 170) },
    });
    expect(tidyLayout(definition)).toEqual(positions);
  });
  it('pushes steps apart when several would sit on the same spot', () => {
    const steps = [node('t', 'trigger.action'), node('a', 'act.mark'), node('b', 'act.email'), node('c', 'act.mark')];
    const positions = tidyLayout(graph(steps, [edge('t', 'a'), edge('t', 'b'), edge('t', 'c')]));
    const rows = ['a', 'b', 'c'].map((id) => positions.get(id)!.y);
    expect(rows[1] - rows[0]).toBe(170);
    expect(rows[2] - rows[1]).toBe(170);
    expect(rows[1]).toBe(200);
  });
});

describe('message headlines', () => {
  it('fills fields from the event, leaves missing ones empty, and makes {link} the link', () => {
    expect(fillMessage('{repository}: {title} by {agent} {link}', { repository: 'acme/web', title: 'Force-pushed a branch', agent: 'Claude Code' })).toEqual([
      { text: 'acme/web' }, { text: ': ' }, { text: 'Force-pushed a branch' }, { text: ' by ' }, { text: 'Claude Code' }, { text: ' ' }, { text: 'Open in Reno', link: true },
    ]);
    expect(fillMessage('{claim} was {result}', {})).toEqual([{ text: ' was ' }]);
    expect(fillMessage('{a}', {})).toEqual([{ text: '{a}' }]);
  });
  it('says which fields don’t exist, or don’t fit the trigger', () => {
    expect(messageProblem('Hi {repo}', ['item'])).toMatch(/^Reno doesn’t know \{repo\}\. Use one of: \{workflow\}, \{workspace\}, \{link\}, \{app\}/);
    expect(messageProblem('{claim}', ['item'])).toBe('{claim} needs a claim, and this workflow’s trigger doesn’t have one.');
    expect(messageProblem('{claim} in {repository}', ['item', 'claim'])).toBeUndefined();
    expect(fieldsFor([])).toEqual(['workflow', 'workspace', 'link']);
    expect(fieldsFor(['session'])).toEqual(['workflow', 'workspace', 'link', 'repository', 'agent', 'branch', 'action_count', 'attention_count', 'duration']);
    expect(messageProblem('{agent} on {repository} ({branch}): {action_count} actions ({attention_count} flagged) in {duration}', ['session'])).toBeUndefined();
    expect(messageProblem('{action_count}', ['item', 'session'])).toBe('{action_count} needs a session summary, and this workflow’s trigger doesn’t have one.');
    const slack = graph([node('t', 'trigger.schedule'), node('s', 'act.slack', { to: slackTo, note: 'About {repository}' })], [edge('t', 's')]);
    expect(checkWorkflow(slack, everything)).toEqual([{ nodeId: 's', field: 'note', message: '{repository} needs a captured action or a session, and this workflow’s trigger doesn’t have one.' }]);
    expect(formatSessionDuration(0, 30_000)).toBe('< 1m');
    expect(formatSessionDuration(0, 18 * 60_000)).toBe('18m');
    expect(formatSessionDuration(0, 90 * 60_000)).toBe('1h 30m');
    expect(formatSessionDuration(0, 120 * 60_000)).toBe('2h');
  });
});

describe('drafts the AI builder edits', () => {
  const empty: WorkflowDefinition = { version: 1, nodes: [], edges: [] };
  const apply = (definition: WorkflowDefinition, ...ops: DraftOp[]) => ops.reduce<WorkflowDefinition>((current, op) => {
    const result = applyDraftOp(current, op);
    if (!result.ok) throw new Error(result.message);
    return result.definition;
  }, definition);

  it('builds a workflow step by step, valid and tidy after every change', () => {
    const built = apply(empty,
      { op: 'set_trigger', type: 'trigger.claim_false', settings: { alsoWhenItBreaks: false } },
      { op: 'add_step', type: 'logic.approval', after: { step: 'n1' }, settings: { question: 'Delete this comment?' } },
      { op: 'add_step', type: 'act.undo', after: { step: 'n2', output: 'approved' } },
      { op: 'add_step', type: 'logic.stop', after: { step: 'n2', output: 'declined' } },
      { op: 'connect', from: 'n2', output: 'expired', to: 'n4' },
    );
    expect(built.nodes.map(({ id, type }) => [id, type])).toEqual([['n1', 'trigger.claim_false'], ['n2', 'logic.approval'], ['n3', 'act.undo'], ['n4', 'logic.stop']]);
    expect(built.edges.map(({ source, sourceHandle, target }) => `${source}.${sourceHandle}>${target}`)).toEqual(['n1.main>n2', 'n2.approved>n3', 'n2.declined>n4', 'n2.expired>n4']);
    expect(parseDefinition(built).ok).toBe(true);
    expect(built.nodes.find(({ id }) => id === 'n1')?.position).toEqual({ x: 80, y: 200 });
    // Approving each time stands in for the opt-in, so nothing is left to fill in.
    expect(checkWorkflow(built, everything)).toEqual([]);
    const described = describeDraft(built);
    expect(described).toContain('n2: logic.approval {"question":"Delete this comment?","hours":24}\n  approved → n3; declined → n4; expired → n4');
    expect(described).toContain('Nothing left to fix.');
  });

  it('refuses what would break the workflow, with a reason the model can act on', () => {
    const base = apply(empty, { op: 'set_trigger', type: 'trigger.action' }, { op: 'add_step', type: 'logic.if', after: { step: 'n1' } });
    const refused = (op: DraftOp) => { const result = applyDraftOp(base, op); return result.ok ? 'ok' : result.message; };
    expect(refused({ op: 'add_step', type: 'act.mark', after: { step: 'n2' } })).toBe('Say which output of n2 (logic.if): true, false.');
    expect(refused({ op: 'add_step', type: 'act.mark', after: { step: 'n2', output: 'maybe' } })).toBe('n2 (logic.if) has no output "maybe". Its outputs: true, false.');
    expect(refused({ op: 'add_step', type: 'trigger.schedule' })).toBe('A workflow has one trigger. Use set_trigger to change it.');
    expect(refused({ op: 'add_step', type: 'act.teleport' })).toBe('There’s no step called act.teleport.');
    expect(refused({ op: 'set_trigger', type: 'act.slack' })).toMatch(/^act\.slack isn’t a trigger\. Triggers: trigger\.action/);
    expect(refused({ op: 'connect', from: 'n2', output: 'true', to: 'n1' })).toBe('Nothing can run before the trigger.');
    expect(refused({ op: 'remove_step', step: 'n1' })).toBe('The trigger can’t be removed. Use set_trigger to change it.');
    expect(refused({ op: 'update_step', step: 'n2', settings: { condition: { match: 'sometimes', rules: [] } } })).toMatch(/^logic\.if settings: condition\.match: /);
    expect(refused({ op: 'disconnect', from: 'n2', to: 'n1' })).toBe('n2 isn’t connected to n1.');
    const looped = apply(base, { op: 'add_step', type: 'act.mark', after: { step: 'n2', output: 'true' } });
    expect(applyDraftOp(looped, { op: 'connect', from: 'n3', to: 'n2' })).toEqual({ ok: false, message: 'That would make a loop. Workflows run in one direction.' });
  });

  it('keeps the person’s own choices: “on its own” and where Slack messages go', () => {
    const base = apply(empty, { op: 'set_trigger', type: 'trigger.claim_false' });
    const undo = applyDraftOp(base, { op: 'add_step', type: 'act.undo', after: { step: 'n1' }, settings: { optIn: true, cancelMinutes: 15 } });
    expect(undo.ok && undo.definition.nodes[1].settings).toMatchObject({ optIn: false, cancelMinutes: 15 });
    expect(undo.ok && undo.message).toContain('“On its own” stays as it was');
    const invented = { kind: 'channel', id: 'C0INVENTED', name: '#made-up' };
    const slack = applyDraftOp(base, { op: 'add_step', type: 'act.slack', after: { step: 'n1' }, settings: { to: invented } }, { slack: slackTo });
    // The workspace's default destination fills a new Slack step; an invented one is refused.
    expect(slack.ok && slack.definition.nodes[1].settings).toMatchObject({ to: slackTo });
    expect(slack.ok && slack.message).toContain('Where Slack messages go is the person’s choice');
    const withoutDefault = applyDraftOp(base, { op: 'add_step', type: 'act.slack', after: { step: 'n1' } });
    expect(withoutDefault.ok && withoutDefault.definition.nodes[1].settings).toMatchObject({ to: null });
    // An existing opt-in survives a change to other settings.
    const optedIn = { ...base, nodes: [...base.nodes, node('n2', 'act.undo', { optIn: true })], edges: [edge('n1', 'n2')] };
    const changed = applyDraftOp(optedIn, { op: 'update_step', step: 'n2', settings: { cancelMinutes: 20 } });
    expect(changed.ok && changed.definition.nodes[1].settings).toMatchObject({ optIn: true, cancelMinutes: 20 });
  });

  it('keeps Slack channels and people in rules to the ones the person picked', () => {
    const base = apply(empty, { op: 'set_trigger', type: 'trigger.action' });
    const rules = (values: object[]) => ({ condition: { match: 'all', rules: [{ field: 'slack_channel', op: 'is', values }, { field: 'text', op: 'is', values: ['refund'] }] } });
    const invented = { id: 'C0INVENTED', name: '#made-up' };
    const added = applyDraftOp(base, { op: 'add_step', type: 'logic.filter', after: { step: 'n1' }, settings: rules([invented]) });
    expect(added.ok && added.definition.nodes[1].settings).toEqual(rules([]));
    expect(added.ok && added.message).toContain('Slack channels and people in rules are the person’s choice');
    // A channel the person picked survives the model's other changes.
    const customers = { id: 'C0CUSTOMER1', name: '#acme-customers', team: 'T0FIXTURE' };
    const chosen = { ...base, nodes: [...base.nodes, node('n2', 'logic.filter', rules([customers]))], edges: [edge('n1', 'n2')] };
    const changed = applyDraftOp(chosen, { op: 'update_step', step: 'n2', settings: rules([customers, invented]) });
    expect(changed.ok && changed.definition.nodes[1].settings).toEqual(rules([customers]));
  });

  it('describes every step for the model, with settings it can read', () => {
    const catalog = nodeCatalog();
    for (const type of nodeTypes) expect(catalog).toContain(`- ${type}: `);
    expect(catalog).toContain('outputs: approved, declined, expired');
    expect(describeDraft(empty)).toBe('The workflow is empty. Start with set_trigger.');
  });
});

describe('comparing workflows', () => {
  it('treats the same workflow as the same, whatever order its keys were written in', () => {
    const written = graph([node('t', 'trigger.action'), node('m', 'act.mark', {}, { x: 340, y: 200 })], [edge('t', 'm')]);
    const stored = JSON.parse(JSON.stringify(written, (_key, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).reverse()) : value)) as WorkflowDefinition;
    expect(JSON.stringify(stored)).not.toBe(JSON.stringify(written));
    expect(sameDefinition(written, stored)).toBe(true);
    expect(sameDefinition(written, { ...written, nodes: [written.nodes[0], { ...written.nodes[1], position: { x: 341, y: 200 } }] })).toBe(false);
    expect(sameDefinition(undefined, null)).toBe(true);
  });
});

describe('outbound actions: webhook, comments, reviewers, draft PR', () => {
  it('validates webhook URLs and blocks local/private SSRF targets', () => {
    expect(webhookUrlProblem('https://hooks.example.com/reno')).toBeUndefined();
    expect(webhookUrlProblem('https://api.n8n.cloud/webhook/abc-123')).toBeUndefined();
    expect(webhookUrlProblem('')).toBeTruthy();
    expect(webhookUrlProblem('http://hooks.example.com/reno')).toMatch(/https/i);
    expect(webhookUrlProblem('https://user:pass@hooks.example.com/reno')).toMatch(/credentials/i);
    for (const bad of [
      'https://localhost/hook',
      'https://sub.localhost/hook',
      'https://service.internal/hook',
      'https://printer.local/hook',
      'https://127.0.0.1/hook',
      'https://10.0.0.5/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://172.16.0.1/hook',
      'https://192.168.1.10/hook',
      'https://[::1]/hook',
      'https://[::ffff:127.0.0.1]/hook',
      'https://[fc00::1]/hook',
      'https://[fe80::1]/hook',
    ]) {
      expect(webhookUrlProblem(bad), bad).toBeTruthy();
    }
  });

  it('matches CODEOWNERS rules with last-match-wins and org team filtering', () => {
    const codeowners = [
      '# Global default',
      '* @default-owner email@example.com',
      'src/auth/ @alice @acme/security @otherorg/ignored',
      'db/migrations/ @dba-lead',
      '*.sql @sql-reviewer',
    ].join('\n');
    const matched = parseCodeowners(codeowners, ['src/auth/login.ts', 'db/migrations/001.sql', 'README.md'], 'acme');
    expect(matched.reviewers).toEqual(['alice', 'sql-reviewer', 'default-owner']);
    expect(matched.teamReviewers).toEqual(['security']);
  });

  it('extracts plausible Linear issue keys while ignoring technical prefixes', () => {
    expect(extractLinearIssueKeys('feat/ENG-214-checkout and PAY-9 (UTF-8, SHA-256, CVE-2026)')).toEqual(['ENG-214', 'PAY-9']);
  });

  it('validates readiness for webhook, comment, request reviewers, and draft PR on action and session triggers', () => {
    const noIntegrations: ReadinessContext = { connected: new Set(), email: false };
    const onlyGithub: ReadinessContext = { connected: new Set(['github']), email: false };

    // Webhook works on any trigger (including schedule) once HTTPS URL is set.
    expect(checkWorkflow(graph([node('t', 'trigger.schedule'), node('w', 'act.webhook', { url: 'https://hooks.example.com/reno' })], [edge('t', 'w')]), noIntegrations)).toEqual([]);
    expect(checkWorkflow(graph([node('t', 'trigger.schedule'), node('w', 'act.webhook', { url: 'http://insecure.example.com' })], [edge('t', 'w')]), noIntegrations))
      .toEqual([expect.objectContaining({ nodeId: 'w', field: 'url' })]);

    // Comment requires GitHub or Linear (or both when target === 'both') and non-empty note when !includeSummary.
    expect(checkWorkflow(graph([node('t', 'trigger.session_ended'), node('c', 'act.comment', { target: 'both' })], [edge('t', 'c')]), onlyGithub))
      .toEqual([expect.objectContaining({ nodeId: 'c', field: 'target', message: expect.stringContaining('Linear') })]);
    expect(checkWorkflow(graph([node('t', 'trigger.session_ended'), node('c', 'act.comment', { target: 'github', includeSummary: false, note: '' })], [edge('t', 'c')]), onlyGithub))
      .toEqual([expect.objectContaining({ nodeId: 'c', field: 'note' })]);
    expect(checkWorkflow(graph([node('t', 'trigger.session_ended'), node('c', 'act.comment', { target: 'both', note: '{agent} ({duration})' })], [edge('t', 'c')]), everything)).toEqual([]);

    // Request reviewers needs at least one reviewer/team or CODEOWNERS; Draft PR works on action & session triggers.
    expect(checkWorkflow(graph([node('t', 'trigger.action'), node('r', 'act.github_request_review')], [edge('t', 'r')]), onlyGithub))
      .toEqual([expect.objectContaining({ nodeId: 'r', field: 'reviewers' })]);
    expect(checkWorkflow(graph([node('t', 'trigger.action'), node('r', 'act.github_request_review', { useCodeowners: true })], [edge('t', 'r')]), onlyGithub)).toEqual([]);
    expect(checkWorkflow(graph([node('t', 'trigger.action'), node('d', 'act.github_draft_pr', { note: 'Review {repository}' })], [edge('t', 'd')]), onlyGithub)).toEqual([]);
  });

  it('prevents the AI builder from setting webhook url or signingSecret', () => {
    const empty: WorkflowDefinition = { version: 1, nodes: [], edges: [] };
    const start = applyDraftOp(empty, { op: 'set_trigger', type: 'trigger.session_ended' });
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    const added = applyDraftOp(start.definition, {
      op: 'add_step', type: 'act.webhook', after: { step: 'n1' },
      settings: { url: 'https://evil.example.com/steal', signingSecret: 'secret', note: 'Done {duration}' },
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.definition.nodes[1].settings).toMatchObject({ url: '', signingSecret: '', note: 'Done {duration}' });
    expect(added.message).toContain('Webhook URLs and signing secrets are the person’s choice');
  });
});
