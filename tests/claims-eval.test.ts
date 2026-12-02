import { describe, expect, it } from 'vitest';
import { stateChecks } from '../packages/core/claims';
import { cases } from '../evals/claims/cases';

describe('claims eval cases', () => {
  it.each(cases.map((item) => [item.id, item] as const))('%s quotes its own message and expects only checks Reno runs', (_, item) => {
    for (const quote of [...item.checked.map(({ quote }) => quote), ...item.unchecked]) expect(item.message.text).toContain(quote);
    for (const { checks } of item.checked) {
      for (const { name } of checks) expect([...stateChecks, 'unsupported']).toContain(name);
    }
  });

  it('has unique ids', () => {
    expect(new Set(cases.map(({ id }) => id)).size).toBe(cases.length);
  });
});
