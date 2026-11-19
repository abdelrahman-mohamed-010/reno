import { describe, expect, it } from 'vitest';
import { claimMatches, dateLabel, dateRange, readDateFilter } from '../apps/web/src/features/inbox/lib/filters';

const now = new Date(2026, 10, 19, 15, 30); // Nov 19, 2026, 15:30 local time
const at = (y: number, m: number, d: number) => new Date(y, m, d).getTime();

describe('date filter', () => {
  it('turns presets into whole local days, ending at the start of tomorrow', () => {
    expect(dateRange({ preset: 'today' }, now)).toEqual({ after: at(2026, 10, 19), before: at(2026, 10, 20) });
    expect(dateRange({ preset: 'yesterday' }, now)).toEqual({ after: at(2026, 10, 18), before: at(2026, 10, 19) });
    expect(dateRange({ preset: '7d' }, now)).toEqual({ after: at(2026, 10, 13), before: at(2026, 10, 20) });
    expect(dateRange({ preset: 'month' }, now)).toEqual({ after: at(2026, 10, 1), before: at(2026, 10, 20) });
  });

  it('includes the whole last day of a custom range', () => {
    expect(dateRange({ from: '2026-11-03', to: '2026-11-05' }, now)).toEqual({ after: at(2026, 10, 3), before: at(2026, 10, 6) });
  });

  it('reads the URL, ignoring bad dates and swapping a reversed range', () => {
    expect(readDateFilter(new URLSearchParams('when=7d'))).toEqual({ preset: '7d' });
    expect(readDateFilter(new URLSearchParams('from=2026-11-05&to=2026-11-03'))).toEqual({ from: '2026-11-03', to: '2026-11-05' });
    expect(readDateFilter(new URLSearchParams('from=2026-11-05'))).toEqual({ from: '2026-11-05', to: '2026-11-05' });
    expect(readDateFilter(new URLSearchParams('when=forever&from=yesterday'))).toBeUndefined();
  });

  it('names presets and ranges', () => {
    expect(dateLabel({ preset: '30d' })).toBe('Last 30 days');
    expect(dateLabel({ from: '2026-11-03', to: '2026-11-03' })).not.toContain('–');
    expect(dateLabel({ from: '2026-11-03', to: '2026-11-05' })).toContain('–');
  });
});

describe('claims filter', () => {
  it('counts claims that stopped holding as not true, like the claim chips', () => {
    expect(claimMatches('broke_later', 'false')).toBe(true);
    expect(claimMatches('false', 'false')).toBe(true);
    expect(claimMatches('partly', 'false')).toBe(false);
    expect(claimMatches(undefined, 'any')).toBe(false);
    expect(claimMatches('true', 'any')).toBe(true);
  });
});
