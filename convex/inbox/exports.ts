// Server-side CSV and JSON export for any inbox list: reads all matching actions across pages using the list's own
// filter rule (lib/listing.ts), enforces workspace auth, and formats the file on the backend within Convex size limits.
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { action, internalQuery } from '../_generated/server';
import { formatExport, type ExportRow } from '../../packages/core/index';
import { toAction } from '../model/actions';
import { assertWorkspace, requireUser } from '../model/auth';
import { sessionsWithDevices } from '../model/sessions';
import { listFilters, listFiltersObject, listQuery, matchesSearch } from './lib/listing';

/** Rows fetched per paginated query transaction. */
export const exportPageSize = 200;
/** Maximum matching actions returned in a single export. */
export const maxExportRows = 5_000;
/** Maximum backend query pages scanned so sparse searches stay fast and bounded. */
export const maxExportPages = 40;
/** UTF-8 payload cap safely below Convex's 16 MiB action return limit. */
export const maxExportBytes = 8 * 1024 * 1024;

type ExportPage = {
  rows: ExportRow[];
  isDone: boolean;
  continueCursor: string;
};

export const page = internalQuery({
  args: {
    userId: v.string(),
    filters: listFiltersObject,
    cursor: v.union(v.string(), v.null()),
    numItems: v.number(),
  },
  handler: async (ctx, { userId, filters, cursor, numItems }): Promise<ExportPage> => {
    await assertWorkspace(ctx, userId, filters.workspaceId);
    const result = await listQuery(ctx.db, userId, filters).paginate({
      cursor,
      numItems: Math.min(Math.max(1, numItems), exportPageSize),
      maximumRowsRead: 512,
    });
    const sessionIds = [...new Set(result.page.map(({ sessionId }) => sessionId))];
    const sessionDocs = await Promise.all(sessionIds.map((id) => ctx.db.query('sessions')
      .withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique()));
    const sessions = new Map(
      (await sessionsWithDevices(ctx, sessionDocs, { userId, workspaceId: filters.workspaceId }))
        .map((session) => [session.id, session]),
    );
    const rows = result.page.flatMap((row) => {
      const session = sessions.get(row.sessionId);
      return matchesSearch(filters.search, row, session?.branch) ? [{ item: toAction(row), session }] : [];
    });
    return { rows, isDone: result.isDone, continueCursor: result.continueCursor };
  },
});

export const generate = action({
  args: {
    ...listFilters,
    format: v.union(v.literal('csv'), v.literal('json')),
    view: v.string(),
  },
  handler: async (ctx, { format, view, ...filters }): Promise<{
    content: string;
    filename: string;
    mimeType: string;
    count: number;
    truncated: boolean;
  }> => {
    const userId = await requireUser(ctx);
    const rows: ExportRow[] = [];
    let cursor: string | null = null;
    let truncated = false;
    let pages = 0;

    while (pages < maxExportPages && rows.length < maxExportRows) {
      pages += 1;
      const next: ExportPage = await ctx.runQuery(internal.inbox.exports.page, {
        userId,
        filters,
        cursor,
        numItems: Math.min(exportPageSize, maxExportRows - rows.length),
      });
      rows.push(...next.rows);
      if (next.isDone) break;
      cursor = next.continueCursor;
      if (pages >= maxExportPages || rows.length >= maxExportRows) {
        truncated = true;
        break;
      }
    }

    if (rows.length > maxExportRows) {
      rows.length = maxExportRows;
      truncated = true;
    }

    const cleanView = view.trim().slice(0, 80) || (filters.attention ? 'Needs attention' : 'All actions');
    return formatExport(rows, { format, view: cleanView, partial: truncated, maxBytes: maxExportBytes });
  },
});
