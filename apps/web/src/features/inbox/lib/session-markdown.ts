import {
  agentName, databaseLabel, displayTitle, failureStands, flagReasons, needsAttention, operationLabel, providerNames,
  type Action, type Session,
} from '@reno/core';
import { activityTime } from '@/lib/format';

function serviceLabel(action: Action): string {
  if (action.app === 'database') return databaseLabel(action.refs) ?? 'Database';
  if (action.app === 'operations') return operationLabel(action.refs) ?? 'Production';
  if (action.app === 'other') return 'Other';
  return providerNames[action.app];
}

function externalUrl(action: Action): string | undefined {
  const url = action.refs.url;
  return url && /^https?:\/\//i.test(url) ? url : undefined;
}

function statusBadges(action: Action): string[] {
  const tags: string[] = [];
  if (action.undone) tags.push('*Undone*');
  else if (failureStands(action)) tags.push('**Failed**');
  else if (needsAttention(action)) {
    const reason = flagReasons(action)[0]?.label;
    tags.push(reason ? `**Needs attention** (${reason})` : '**Needs attention**');
  } else if (action.reviewed) tags.push('Reviewed');
  return tags;
}

/**
 * Formats a session timeline as clean Markdown ready to paste into Slack, GitHub, or an incident note.
 * Actions are emitted chronologically so teammates can read what the agent did in order.
 */
export function formatSessionMarkdown({ actions, session, partial }: {
  actions: Action[];
  session?: Session;
  partial?: boolean;
}): string {
  const ordered = [...actions].sort((a, b) => a.at - b.at);
  const first = ordered[0];
  const who = first ? agentName(first) : 'Agent';
  const where = session?.repo ?? session?.folder;
  const headingParts = [who, where].filter(Boolean).join(' · ');
  const branch = session?.branch ? ` (\`${session.branch}\`)` : '';
  const lines: string[] = [`### ${headingParts}${branch}`, ''];

  for (const action of ordered) {
    const time = activityTime(action.at).text;
    const service = serviceLabel(action);
    const title = displayTitle(action);
    const url = externalUrl(action);
    const link = url ? ` — [Open](${url})` : '';
    const badges = statusBadges(action);
    const suffix = badges.length ? ` · ${badges.join(' · ')}` : '';
    lines.push(`- **${time}** · ${service} · ${title}${link}${suffix}`);
  }

  if (partial) {
    lines.push('', `_Showing ${ordered.length} actions around the selected item._`);
  }
  return lines.join('\n');
}
