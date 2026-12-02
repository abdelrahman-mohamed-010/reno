import { useEffect } from 'react';
import { preloadMarkdownEditor } from '@reno/ui';
import { slackToMarkdown, type Action, type CapabilityFix } from '@reno/core';
import type { Id } from '@/lib/convex';
import { canRun, useCapabilities } from './use-capabilities';
import { useCommentEdit } from './use-comment-edit';
import { useCommentSource } from './use-source-checks';

/**
 * The message or comment the agent sent, as the record shows it, with Edit and Load: the comment loaded from GitHub or
 * Linear when Reno has no text or link, and your edits made in place. Whether each can run comes from `capability`, so
 * the menu says why when it can't. A Slack message is edited only with your own Slack account, never Reno's app.
 */
export function useMessage(item: Action, content: string | undefined, workspaceId?: Id<'workspaces'>) {
  const capabilities = useCapabilities();
  const editCan = capabilities.of(item, 'edit');
  const loadCan = capabilities.of(item, 'load');
  const source = useCommentSource(item, canRun(loadCan), workspaceId);
  const edit = useCommentEdit(item, canRun(editCan), workspaceId);
  const editing = edit.draft !== undefined;
  const canEdit = canRun(editCan);
  // The editor's code is fetched while the comment is on screen, so Edit opens without a loading step.
  useEffect(() => { if (canEdit && item.app !== 'slack') preloadMarkdownEditor(); }, [canEdit, item.app]);
  return {
    edit, source, editing, editCan, loadCan,
    /** A Slack message's text now: your edit made in Reno, or what the agent sent. */
    slackText: edit.current ? slackToMarkdown(edit.current.body, item.slackNames?.people) : content,
    fixHref: (fix: CapabilityFix) => capabilities.fixHref(fix),
    /**
     * Edit: open the editor where the message is, and bring it into view. A comment opens at once with the text on
     * screen while the latest loads behind it; a Slack message's editable text differs from what's shown, so it loads first.
     */
    startEdit() {
      edit.open(item.app === 'slack' ? undefined : edit.current?.body ?? source.body);
      document.getElementById('item-record')?.scrollIntoView({ block: 'nearest' });
    },
  };
}
