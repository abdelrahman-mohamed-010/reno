import { useEffect, useState } from 'react';
import { useQuery } from 'convex/react';
import type { Action, Session } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { useWorkspace } from '@/lib/workspace';
import { formatSessionMarkdown } from '../lib/session-markdown';
import { pauseLabel, relatedTo, subjectsOf, timelinePause } from '../lib/timeline';

/** Actions shown on each side of the item before "Show more". */
const around = 3;

/** What the item's session did around it: the actions to show, how many are tucked away, and whether there are more. */
export function useSessionTimeline(item: Action, session?: Session, workspaceId?: Id<'workspaces'>) {
  const { toast } = useWorkspace();
  const timeline = useQuery(api.inbox.items.sessionTimeline, { id: item.id, workspaceId });
  const [shown, setShown] = useState({ earlier: around, later: around });
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const actions = timeline?.actions ?? [];
  const index = Math.max(0, actions.findIndex(({ id }) => id === item.id));
  const start = Math.max(0, index - shown.earlier);
  const end = Math.min(actions.length, index + 1 + shown.later);
  const subjects = subjectsOf(item);
  const visible = actions.slice(start, end).map((action, position) => {
    const previous = actions[start + position - 1];
    const gap = previous && action.at - previous.at >= timelinePause ? pauseLabel(action.at - previous.at) : undefined;
    return { action, current: action.id === item.id, related: relatedTo(item, action, subjects), gap };
  });
  const partial = Boolean(timeline?.moreBefore || timeline?.moreAfter);

  async function copySummary() {
    if (!actions.length) return;
    const markdown = formatSessionMarkdown({ actions, session, partial });
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      toast('Session summary copied as Markdown');
    } catch {
      toast('Reno couldn’t copy to the clipboard.');
    }
  }

  return {
    loading: timeline === undefined,
    /** Only this item in its session: nothing to show. */
    alone: actions.length <= 1,
    actions, visible, count: actions.length,
    earlier: start, later: actions.length - end,
    /** All loaded actions are showing, and the session has more than Reno loaded around the item. */
    beyond: Boolean(timeline && ((start === 0 && timeline.moreBefore) || (end === actions.length && timeline.moreAfter))),
    partial, copied, copySummary,
    showEarlier: () => setShown((current) => ({ ...current, earlier: actions.length })),
    showLater: () => setShown((current) => ({ ...current, later: actions.length })),
  };
}
