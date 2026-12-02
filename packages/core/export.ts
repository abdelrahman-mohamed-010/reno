// Formatting inbox actions for CSV and JSON audit exports, shared by the backend exporter and tests.
import type { Action, Session } from './index';
import { databaseLabel } from './database';
import { agentName, attentionReason, displayTitle, flagReasons } from './notifications';
import { operationLabel } from './operations';
import { providerNames } from './providers';
import { failureStands } from './write-checks';

export type ExportFormat = 'csv' | 'json';

export interface ExportRow {
  item: Action;
  session?: Session;
}

const csvColumns = [
  'time_iso', 'agent', 'service', 'app', 'type', 'title', 'destination', 'status', 'flags',
  'reviewed', 'undone', 'session_id', 'repo', 'branch', 'url', 'error', 'content',
] as const;

function serviceLabel(item: Action): string {
  if (item.app === 'database') return databaseLabel(item.refs) ?? 'Database';
  if (item.app === 'operations') return operationLabel(item.refs) ?? 'Production';
  if (item.app === 'other') return 'Other';
  return providerNames[item.app];
}

function statusOf(item: Action): string {
  if (item.undone) return 'undone';
  if (failureStands(item)) return 'failed';
  if (attentionReason(item)) return 'needs_attention';
  if (item.reviewed) return 'reviewed';
  return 'quiet';
}

/** Escapes a value per RFC-4180 and neutralizes spreadsheet formula prefixes (=, +, -, @, tab, CR). */
export function csvCell(value: unknown): string {
  const raw = value === undefined || value === null ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

function normalizeRow({ item, session }: ExportRow) {
  return {
    time_iso: new Date(item.at).toISOString(),
    agent: agentName(item),
    service: serviceLabel(item),
    app: item.app,
    type: item.type,
    title: displayTitle(item),
    destination: item.destination,
    status: statusOf(item),
    flags: flagReasons(item).map(({ label }) => label),
    reviewed: Boolean(item.reviewed),
    undone: Boolean(item.undone),
    session_id: item.sessionId,
    repo: session?.repo ?? session?.folder ?? '',
    branch: session?.branch ?? '',
    url: item.refs.url ?? '',
    error: item.error ?? '',
    content: item.content ?? '',
  };
}

/** Generates a UTF-8 BOM RFC-4180 CSV export safe to open directly in Excel, Sheets, or Numbers. */
export function toActionsCsv(rows: ExportRow[]): string {
  const lines = [csvColumns.join(',')];
  for (const row of rows) {
    const record = normalizeRow(row);
    const values = csvColumns.map((column) =>
      column === 'flags' ? csvCell(record.flags.join('; ')) : csvCell(record[column]));
    lines.push(values.join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** Generates a clean, self-describing JSON audit export without internal database metadata. */
export function toActionsJson(rows: ExportRow[], meta: { view: string; partial?: boolean; exportedAt?: Date }): string {
  const payload = {
    exportedAt: (meta.exportedAt ?? new Date()).toISOString(),
    view: meta.view,
    count: rows.length,
    partial: Boolean(meta.partial),
    actions: rows.map(normalizeRow),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/** Builds a clean, filesystem-safe download filename such as "reno-needs-attention-2026-12-02.csv". */
export function exportFilename(viewName: string, extension: ExportFormat, now = new Date()): string {
  const slug = viewName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'actions';
  const date = now.toISOString().slice(0, 10);
  return `reno-${slug}-${date}.${extension}`;
}

const byteLength = (text: string) => new TextEncoder().encode(text).byteLength;

/**
 * Formats rows as CSV or JSON, optionally capping the UTF-8 byte size by keeping the largest prefix that fits.
 * When capped, `truncated` is true and JSON metadata records `partial: true`.
 */
export function formatExport(rows: ExportRow[], options: {
  format: ExportFormat;
  view: string;
  partial?: boolean;
  maxBytes?: number;
  exportedAt?: Date;
}): { content: string; filename: string; mimeType: string; count: number; truncated: boolean } {
  const { format, view, maxBytes, exportedAt = new Date() } = options;
  let truncated = Boolean(options.partial);
  const mimeType = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
  const render = (subset: ExportRow[], partial: boolean) => format === 'csv'
    ? toActionsCsv(subset)
    : toActionsJson(subset, { view, partial, exportedAt });

  let included = rows;
  let content = render(included, truncated);

  if (maxBytes !== undefined && byteLength(content) > maxBytes) {
    truncated = true;
    let low = 0;
    let high = rows.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (byteLength(render(rows.slice(0, mid), true)) <= maxBytes) low = mid;
      else high = mid - 1;
    }
    included = rows.slice(0, low);
    content = render(included, true);
  }

  return {
    content,
    filename: exportFilename(view, format, exportedAt),
    mimeType,
    count: included.length,
    truncated,
  };
}
