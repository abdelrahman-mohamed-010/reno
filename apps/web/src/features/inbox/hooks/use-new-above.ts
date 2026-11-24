import { useEffect, useState } from 'react';
import type { Action } from '@reno/core';

/**
 * New actions appear in the list as they arrive. Scrolled down, the browser keeps the rows you're reading in place
 * (scroll anchoring), and this counts what arrived above, for a pill that scrolls back to the top. At the top,
 * everything listed counts as seen.
 */
export function useNewAbove(rows: { item: Action }[], key: string) {
  const [list, setList] = useState<HTMLDivElement | null>(null);
  const [atTop, setAtTop] = useState(true);
  const [seen, setSeen] = useState<{ key: string; at: number }>();
  const newest = rows[0]?.item.at ?? 0;
  const anchor = seen?.key === key ? seen.at : undefined;

  useEffect(() => {
    if (!list) return;
    const check = () => setAtTop(list.scrollTop < 8);
    check();
    list.addEventListener('scroll', check, { passive: true });
    return () => list.removeEventListener('scroll', check);
  }, [list]);
  useEffect(() => { if (atTop || anchor === undefined) setSeen({ key, at: newest }); }, [atTop, anchor, key, newest]);

  return {
    ref: setList,
    count: atTop || anchor === undefined ? 0 : rows.filter(({ item }) => item.at > anchor).length,
    toTop: () => list?.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }),
  };
}
