import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { agentName, agentNames, collectorOutdated, collectorVersion } from './index';

describe('agents and the collector', () => {
  it('ships the collector version its package says', () => {
    const cli = JSON.parse(readFileSync(new URL('../cli/package.json', import.meta.url), 'utf8')) as { version: string };
    expect(collectorVersion).toBe(cli.version);
  });

  it('says when a device’s collector is older, and counts an unknown one as older', () => {
    expect(collectorOutdated(collectorVersion)).toBe(false);
    expect(collectorOutdated('0.9.4')).toBe(true);
    expect(collectorOutdated('0.10.0')).toBe(false);
    expect(collectorOutdated('1.0.0')).toBe(false);
    expect(collectorOutdated(undefined)).toBe(true);
  });

  it('names each agent, with Claude Code for an action that names none', () => {
    expect(agentName({})).toBe('Claude Code');
    expect(agentName({ agent: 'cursor' })).toBe('Cursor');
    expect(agentName({ agent: 'codex' })).toBe('Codex CLI');
    expect(Object.keys(agentNames)).toEqual(['claude', 'cursor', 'codex']);
  });
});
