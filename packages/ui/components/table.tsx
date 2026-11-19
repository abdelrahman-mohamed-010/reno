// Tables: rows of records with columns, such as workflow runs. A row opens its record through the link in its first
// cell, which covers the whole row (`TableRowLink`), so the row is one big target and still a real link.
import type { ReactNode } from 'react';
import { IconButton } from '../primitives/button';
import { Chip, type Tone } from '../primitives/feedback';

export function DataTable({ label, children, footer, className = '' }: { label: string; children: ReactNode; footer?: ReactNode; className?: string }) {
  return <div className={`uiTableWrap ${className}`}>
    <div className="uiTableScroll uiScroll"><table className="uiTable" aria-label={label}>{children}</table></div>
    {footer}
  </div>;
}

/**
 * The table's footer: which rows are showing ("21–40 of 57"), and the previous and next page. Leave `total` out while
 * more rows may follow; leave out `onPrevious` or `onNext` where there's no page to go to.
 */
export function TablePager({ label, from, to, total, onPrevious, onNext }: {
  label: string; from: number; to: number; total?: number; onPrevious?: () => void; onNext?: () => void;
}) {
  return <nav className="uiTablePager" aria-label={`${label} pages`}>
    <span>{from}–{to}{total === undefined ? '' : ` of ${total}`}</span>
    <IconButton icon="left" label="Previous page" disabled={!onPrevious} onClick={onPrevious}/>
    <IconButton icon="right" label="Next page" disabled={!onNext} onClick={onNext}/>
  </nav>;
}

export type Column = { label: string; align?: 'start' | 'end'; width?: 'fit' | 'fill'; hideOnMobile?: boolean };

export function TableHead({ columns }: { columns: Column[] }) {
  return <thead><tr>
    {columns.map((column) => <th key={column.label} scope="col" data-align={column.align} data-width={column.width} data-mobile={column.hideOnMobile ? 'hide' : undefined}>
      {column.label}
    </th>)}
  </tr></thead>;
}

export function TableRow({ children, selected }: { children: ReactNode; selected?: boolean }) {
  return <tr data-selected={selected || undefined}>{children}</tr>;
}

export function TableCell({ children, align, hideOnMobile, className = '' }: { children?: ReactNode; align?: 'start' | 'end'; hideOnMobile?: boolean; className?: string }) {
  return <td data-align={align} data-mobile={hideOnMobile ? 'hide' : undefined} className={className}>{children}</td>;
}

/** Two lines in one cell: the main text, and a quieter line under it. */
export function CellText({ main, sub }: { main: ReactNode; sub?: ReactNode }) {
  return <span className="uiCellText"><span className="uiCellMain">{main}</span>{sub && <span className="uiCellSub">{sub}</span>}</span>;
}

export type RunBadgeState = 'running' | 'waiting' | 'succeeded' | 'failed' | 'canceled' | 'skipped';
const badgeTone: Record<RunBadgeState, Tone> = { running: 'brand', waiting: 'warn', succeeded: 'ok', failed: 'bad', canceled: 'mute', skipped: 'mute' };

/** A run's status as a colored badge with its word, readable without color. */
export function RunBadge({ state, label }: { state: RunBadgeState; label: string }) {
  return <Chip tone={badgeTone[state]}>{label}</Chip>;
}
