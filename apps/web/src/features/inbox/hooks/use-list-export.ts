import { useAction } from 'convex/react';
import { useMutation } from '@tanstack/react-query';
import type { ExportFormat } from '@reno/core';
import { useCommands, type Command } from '@/lib/commands';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { useWorkspace } from '@/lib/workspace';
import { downloadFile } from '../lib/export';
import type { ListArgs } from './use-list-delete';

/**
 * Backend-generated CSV and JSON export for the current inbox list (its view, search, and filters).
 * Pages through all matching actions on the Convex backend rather than only the rows currently loaded in the browser.
 */
export function useListExport(args: ListArgs, { view, empty }: { view: string; empty: boolean }) {
  const { toast } = useWorkspace();
  const generate = useAction(api.inbox.exports.generate);
  const exporter = useMutation({
    mutationFn: (format: ExportFormat) => generate({ ...args, format, view }),
    onSuccess: ({ content, filename, mimeType, count, truncated }, format) => {
      if (!count) {
        toast('There are no matching actions to export.');
        return;
      }
      downloadFile(content, filename, mimeType);
      const label = format.toUpperCase();
      const total = count.toLocaleString();
      toast(truncated
        ? `Exported first ${total} matching actions as ${label}`
        : `Exported ${total} ${count === 1 ? 'action' : 'actions'} as ${label}`);
    },
    onError: (error) => {
      toast(readableError(error, 'Reno couldn’t export this list.'));
    },
  });

  function run(format: ExportFormat) {
    if (empty || exporter.isPending) return;
    exporter.mutate(format);
  }

  useCommands('inboxExport', empty ? [] : [
    { id: 'inbox.exportCsv', group: 'Inbox', label: 'Export list as CSV', logo: 'csv',
      keywords: ['download', 'spreadsheet', 'audit'], run: () => run('csv') } satisfies Command,
    { id: 'inbox.exportJson', group: 'Inbox', label: 'Export list as JSON', logo: 'json',
      keywords: ['download', 'data', 'audit'], run: () => run('json') } satisfies Command,
  ]);

  return {
    enabled: !empty,
    busy: exporter.isPending,
    pendingFormat: exporter.isPending ? exporter.variables : undefined,
    csv: () => run('csv'),
    json: () => run('json'),
  };
}
