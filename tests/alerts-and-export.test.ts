import { describe, expect, it, vi } from 'vitest';
import { csvCell, exportFilename, formatExport, toActionsCsv, toActionsJson, type Action, type Session } from '@reno/core';
import { playAlertSound } from '@/lib/alert-sound';
import { formatSessionMarkdown } from '@/features/inbox/lib/session-markdown';

const baseSession: Session = {
  id: 'sess-1',
  repo: 'acme/web',
  branch: 'feat/billing-fix',
  startedAt: Date.parse('2026-12-01T14:00:00Z'),
};

function makeAction(overrides: Partial<Action>): Action {
  return {
    id: 'act-1',
    sessionId: 'sess-1',
    at: Date.parse('2026-12-01T14:02:00Z'),
    agent: 'claude',
    app: 'github',
    type: 'pull_request',
    title: 'Opened pull request #318',
    destination: 'acme/web#318',
    tool: 'gh pr create',
    result: 'ok',
    refs: {},
    reviewed: false,
    ...overrides,
  };
}

describe('playAlertSound', () => {
  it('resumes a suspended AudioContext and schedules a two-tone chime', async () => {
    const start = vi.fn();
    const stop = vi.fn();
    const setValueAtTime = vi.fn();
    const exponentialRampToValueAtTime = vi.fn();
    const connect = vi.fn();
    const disconnect = vi.fn();
    let state: AudioContextState = 'suspended';
    const fakeContext = {
      get state() { return state; },
      currentTime: 10,
      destination: {},
      resume: vi.fn(async () => { state = 'running'; }),
      createOscillator: vi.fn(() => ({
        type: 'sine',
        frequency: { setValueAtTime },
        connect,
        disconnect,
        start,
        stop,
        onended: null as (() => void) | null,
      })),
      createGain: vi.fn(() => ({
        gain: { setValueAtTime, exponentialRampToValueAtTime },
        connect,
        disconnect,
      })),
    } as unknown as AudioContext;

    const played = await playAlertSound(fakeContext);
    expect(played).toBe(true);
    expect(fakeContext.resume).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(2);
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it('returns false quietly when no AudioContext is available', async () => {
    expect(await playAlertSound(undefined)).toBe(false);
  });
});

describe('formatSessionMarkdown', () => {
  it('formats a chronological Markdown session summary with flags, links, and undo state', () => {
    const slackFlagged = makeAction({
      id: 'act-2',
      at: Date.parse('2026-12-01T14:04:00Z'),
      app: 'slack',
      type: 'message',
      title: 'Sent message in #customers',
      destination: '#customers',
      refs: { url: 'https://acme.slack.com/archives/C1/p1' },
      workflowFlag: { workflowId: 'wf-1', name: 'Sensitive channels', at: Date.parse('2026-12-01T14:04:01Z') },
    });
    const prOpened = makeAction({
      id: 'act-1',
      at: Date.parse('2026-12-01T14:02:00Z'),
      refs: { url: 'https://github.com/acme/web/pull/318' },
      reviewed: true,
    });
    const undoneLinear = makeAction({
      id: 'act-3',
      at: Date.parse('2026-12-01T14:05:00Z'),
      app: 'linear',
      type: 'issue',
      title: 'Created ENG-214',
      destination: 'ENG-214',
      undone: { at: Date.parse('2026-12-01T14:06:00Z'), by: 'you' },
    });

    // Pass out of order to verify chronological sorting.
    const md = formatSessionMarkdown({ actions: [undoneLinear, slackFlagged, prOpened], session: baseSession, partial: true });
    const lines = md.split('\n');
    expect(lines[0]).toBe('### Claude Code · acme/web (`feat/billing-fix`)');
    expect(lines[2]).toContain('GitHub · Opened pull request #318 — [Open](https://github.com/acme/web/pull/318) · Reviewed');
    expect(lines[3]).toContain('Slack · Sent message in #customers — [Open](https://acme.slack.com/archives/C1/p1) · **Needs attention** (Sensitive channels)');
    expect(lines[4]).toContain('Linear · Created ENG-214 · *Undone*');
    expect(md).toContain('_Showing 3 actions around the selected item._');
  });
});

describe('inbox CSV and JSON export', () => {
  it('escapes quotes, newlines, and spreadsheet formula prefixes in CSV cells', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('hello, "world"')).toBe('"hello, ""world"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(csvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(csvCell('+cmd|calc')).toBe("'+cmd|calc");
    expect(csvCell('@evil')).toBe("'@evil");
  });

  it('produces UTF-8 BOM CSV and structured JSON audit exports', () => {
    const item = makeAction({
      app: 'slack',
      type: 'message',
      title: 'Sent message in #customers',
      destination: '#customers',
      content: 'Billing fix is live, "please retry"',
      refs: { url: 'https://acme.slack.com/archives/C1/p1' },
      workflowFlag: { workflowId: 'wf-1', name: 'Sensitive channels', at: Date.parse('2026-12-01T14:02:01Z') },
    });

    const csv = toActionsCsv([{ item, session: baseSession }]);
    expect(csv.startsWith('\uFEFFtime_iso,agent,service,')).toBe(true);
    expect(csv).toContain('Claude Code,Slack,slack,message,Sent message in #customers,#customers,needs_attention,Sensitive channels');
    expect(csv).toContain('"Billing fix is live, ""please retry"""');

    const jsonText = toActionsJson([{ item, session: baseSession }], {
      view: 'Needs attention',
      partial: false,
      exportedAt: new Date('2026-12-01T15:00:00Z'),
    });
    const parsed = JSON.parse(jsonText);
    expect(parsed.exportedAt).toBe('2026-12-01T15:00:00.000Z');
    expect(parsed.view).toBe('Needs attention');
    expect(parsed.count).toBe(1);
    expect(parsed.partial).toBe(false);
    expect(parsed.actions[0]).toMatchObject({
      agent: 'Claude Code',
      service: 'Slack',
      type: 'message',
      status: 'needs_attention',
      flags: ['Sensitive channels'],
      url: 'https://acme.slack.com/archives/C1/p1',
      repo: 'acme/web',
      branch: 'feat/billing-fix',
    });
  });

  it('builds filesystem-safe export filenames', () => {
    expect(exportFilename('Needs attention', 'csv', new Date('2026-12-02T00:00:00Z')))
      .toBe('reno-needs-attention-2026-12-02.csv');
    expect(exportFilename('Slack / #customers!', 'json', new Date('2026-12-02T00:00:00Z')))
      .toBe('reno-slack-customers-2026-12-02.json');
  });

  it('caps export payload size cleanly and marks JSON exports as partial when truncated', () => {
    const rows = Array.from({ length: 10 }, (_, index) => ({
      item: makeAction({ id: `act-${index}`, title: `Action ${index}`, content: 'x'.repeat(200) }),
      session: baseSession,
    }));
    const result = formatExport(rows, {
      format: 'json',
      view: 'All actions',
      maxBytes: 1200,
      exportedAt: new Date('2026-12-02T00:00:00Z'),
    });
    expect(result.truncated).toBe(true);
    expect(result.count).toBeGreaterThan(0);
    expect(result.count).toBeLessThan(10);
    expect(new TextEncoder().encode(result.content).byteLength).toBeLessThanOrEqual(1200);
    const parsed = JSON.parse(result.content);
    expect(parsed.partial).toBe(true);
    expect(parsed.count).toBe(result.count);
  });
});
