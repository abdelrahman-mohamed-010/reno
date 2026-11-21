import { editableComment, slackToMarkdown, type Action } from '@reno/core';
import type { Id } from '@/lib/convex';
import { settingsRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import { useCommentEdit } from './use-comment-edit';

/**
 * A Slack message the agent sent as you: edited in place with your own Slack account, never Reno's bot.
 * Without the account, the menu offers adding it instead.
 */
export function useSlackMessage(item: Action, content: string | undefined, workspaceId?: Id<'workspaces'>) {
  const { snapshot } = useWorkspace();
  const account = snapshot.integrations.find(({ provider }) => provider === 'slack')?.slackAccount;
  const usable = Boolean(account && !account.error);
  const edit = useCommentEdit(item, usable, workspaceId);
  const editing = edit.draft !== undefined;
  const text = edit.current ? slackToMarkdown(edit.current.body, item.slackNames?.people) : content;
  return {
    edit, editing, text,
    edited: Boolean(edit.current),
    setupHref: editableComment(item) && !usable ? workspaceHref(settingsRoutes.integrations, workspaceId) : undefined,
  };
}
