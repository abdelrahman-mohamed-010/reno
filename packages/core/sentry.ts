export const sentryOrganization = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export const sentryGroupId = /^[1-9]\d{0,19}$/;
export const sentryShortId = /^[A-Z0-9][A-Z0-9_-]{0,58}-[A-Z0-9]{1,20}$/;

export type SentryConnection = { organization: string; region: 'us' | 'de' };
export type SentryOutcome = {
  checkedAt: number; events: number; capped: boolean; url: string; latestAt?: number;
  issueStatus: 'resolved' | 'unresolved' | 'ignored' | 'other';
};

export function sentryIssueId(value?: string) {
  const id = value?.toUpperCase();
  return id && (sentryGroupId.test(id) || sentryShortId.test(id)) ? id : undefined;
}

export function sentryIssueLocation(value?: string) {
  if (!value || value.length > 1000) return;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return;
    const subdomain = /^([a-z0-9-]+)\.sentry\.io$/.exec(url.hostname)?.[1];
    const path = subdomain && subdomain !== 'www'
      ? /^\/issues\/([^/]+)\/?$/.exec(url.pathname)
      : url.hostname === 'sentry.io' || url.hostname === 'www.sentry.io'
        ? /^\/organizations\/([a-z0-9-]+)\/issues\/([^/]+)\/?$/.exec(url.pathname) : null;
    const organization = path?.length === 3 ? path[1] : subdomain;
    const id = sentryIssueId(path?.at(-1));
    if (id && organization && sentryOrganization.test(organization)) {
      return { organization, id, url: `https://${organization}.sentry.io/issues/${id}/` };
    }
  } catch { /* Some Sentry tools return an issue ID instead of a URL. */ }
}

export function sentryToolOperation(tool: string) {
  const direct = /^sentry[._](update_issue|execute_sentry_tool)$/i.exec(tool);
  const mcp = /^mcp__(.+)__(update_issue|execute_sentry_tool)$/i.exec(tool);
  if (direct) return direct[1].toLowerCase();
  if (mcp && /(?:^|[_-])sentry(?:$|[_-])/i.test(mcp[1])) return mcp[2].toLowerCase();
}
