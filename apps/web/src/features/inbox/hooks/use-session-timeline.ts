import { useState } from 'react';
import { useQuery } from 'convex/react';
import type { Action } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { pauseLabel, relatedTo, subjectsOf, timelinePause } from '../lib/timeline';

/** Actions shown on each side of the item before "Show more". */
const around = 3;

/** What the item's session did around it: the actions to show, how many are tucked away, and whether there are more. */
export function useSessionTimeline(item: Action, workspaceId?: Id<'workspaces'>) {
  const timeline = useQuery(api.inbox.items.sessionTimeline, { id: item.id, workspaceId });
  const [shown, setShown] = useState({ earlier: around, later: around });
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
  return {
    loading: timeline === undefined,
    /** Only this item in its session: nothing to show. */
    alone: actions.length <= 1,
    visible, count: actions.length,
    earlier: start, later: actions.length - end,
    /** All loaded actions are showing, and the session has more than Reno loaded around the item. */
    beyond: Boolean(timeline && ((start === 0 && timeline.moreBefore) || (end === actions.length && timeline.moreAfter))),
    partial: Boolean(timeline?.moreBefore || timeline?.moreAfter),
    showEarlier: () => setShown((current) => ({ ...current, earlier: actions.length })),
    showLater: () => setShown((current) => ({ ...current, later: actions.length })),
  };
}
