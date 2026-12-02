// Pure helpers for outbound workflow actions: SSRF-safe webhook URL validation, GitHub reviewer/team normalization,
// CODEOWNERS matching, and linked Linear issue identifier extraction.

const ipv4Pattern = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const blockedHosts = new Set(['localhost', 'metadata.google.internal', 'metadata.goog', 'host.docker.internal']);

function isPrivateIpv4(host: string): boolean {
  const match = ipv4Pattern.exec(host);
  if (!match) return false;
  const parts = match.slice(1).map(Number);
  if (parts.some((n) => n > 255)) return true;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127
    || (a === 100 && b >= 64 && b <= 127) // CGNAT 100.64.0.0/10
    || (a === 169 && b === 254) // Link-local & cloud metadata
    || (a === 172 && b >= 16 && b <= 31) // RFC1918
    || (a === 192 && b === 168) // RFC1918
    || (a === 192 && b === 0 && parts[2] === 0)
    || (a === 198 && (b === 18 || b === 19)) // Benchmarking
    || a >= 224; // Multicast & reserved
}

function isPrivateIpv6(rawHost: string): boolean {
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1).toLowerCase() : rawHost.toLowerCase();
  if (!host.includes(':')) return false;
  if (host === '::' || host === '::1') return true;
  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (host.startsWith('::ffff:')) {
    const tail = host.slice(7);
    if (isPrivateIpv4(tail)) return true;
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hex) {
      const hi = parseInt(hex[1], 16);
      const lo = parseInt(hex[2], 16);
      return isPrivateIpv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
    }
    return true;
  }
  const first = parseInt(host.split(':')[0] || '0', 16);
  // fc00::/7 (unique local), fe80::/10 (link-local), ff00::/8 (multicast)
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
}

/** Validates an outbound webhook URL. Requires HTTPS and blocks loopback, link-local, and private network hosts. */
export function webhookUrlProblem(raw: string): string | undefined {
  const value = raw.trim();
  if (!value) return 'Enter the webhook URL.';
  let parsed: URL;
  try { parsed = new URL(value); } catch { return 'Use a full HTTPS URL, like https://hooks.example.com/reno.'; }
  if (parsed.protocol !== 'https:') return 'Webhook URLs must start with https://.';
  if (parsed.username || parsed.password) return 'Remove credentials from the URL; use the signing secret instead.';
  const host = parsed.hostname.toLowerCase();
  if (!host || !host.includes('.') && !host.includes(':')) return 'Use a public HTTPS domain.';
  if (blockedHosts.has(host) || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return 'Webhook URLs must point to a public host, not a local or internal address.';
  }
  if (isPrivateIpv4(host) || isPrivateIpv6(host) || /^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return 'Webhook URLs must point to a public host, not a private IP address.';
  }
  return undefined;
}

/** Normalizes a GitHub username ("@octocat" -> "octocat"). */
export const normalizeGithubReviewer = (value: string) => value.trim().replace(/^@+/, '');

/** Normalizes a GitHub team slug ("@acme/security-team" or "acme/security-team" -> "security-team"). */
export const normalizeGithubTeam = (value: string) => {
  const cleaned = value.trim().replace(/^@+/, '');
  const slash = cleaned.indexOf('/');
  return slash >= 0 ? cleaned.slice(slash + 1) : cleaned;
};

export const githubReviewerPattern = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/;
export const githubTeamPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/;

/** Turns a CODEOWNERS glob pattern into a RegExp matching repo-relative paths (without leading slash). */
function codeownersRegex(rawPattern: string): RegExp {
  const anchored = rawPattern.startsWith('/');
  const dirOnly = rawPattern.endsWith('/');
  let pattern = rawPattern.replace(/^\/+/, '');
  if (dirOnly) pattern = pattern.replace(/\/+$/, '');
  const hasSlash = pattern.includes('/');
  // Escape regex metacharacters except glob tokens (* and ?).
  let body = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') { body += '(?:.*/)?'; i += 2; }
        else { body += '.*'; i += 1; }
      } else {
        body += '[^/]*';
      }
    } else if (ch === '?') {
      body += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      body += `\\${ch}`;
    } else {
      body += ch;
    }
  }
  const prefix = anchored || hasSlash ? '^' : '(?:^|/)';
  const suffix = dirOnly ? '/.*$' : '(?:/.*)?$';
  return new RegExp(`${prefix}${body}${suffix}`);
}

/**
 * Matches changed PR file paths against a GitHub CODEOWNERS file.
 * Follows GitHub's last-matching-rule-wins semantics per file and returns deduplicated GitHub handles and team slugs.
 */
export function parseCodeowners(content: string, changedFiles: string[], repoOwner?: string): { reviewers: string[]; teamReviewers: string[] } {
  const rules: { regex: RegExp; owners: string[] }[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/(^|\s)#.*$/, '').trim();
    if (!line) continue;
    const tokens = line.split(/\s+/);
    if (tokens.length < 2) continue;
    const [pattern, ...owners] = tokens;
    try { rules.push({ regex: codeownersRegex(pattern), owners }); } catch { continue; }
  }
  const reviewers = new Set<string>();
  const teamReviewers = new Set<string>();
  const ownerLower = repoOwner?.toLowerCase();
  for (const file of changedFiles) {
    const normalized = file.replace(/^\/+/, '');
    let matched: string[] | undefined;
    for (const rule of rules) {
      if (rule.regex.test(normalized)) matched = rule.owners;
    }
    if (!matched) continue;
    for (const entry of matched) {
      if (!entry.startsWith('@')) continue; // Skip bare email addresses; GitHub review API needs handles or teams.
      const value = entry.slice(1);
      const slash = value.indexOf('/');
      if (slash > 0) {
        const org = value.slice(0, slash).toLowerCase();
        const team = value.slice(slash + 1);
        if ((!ownerLower || org === ownerLower) && githubTeamPattern.test(team)) teamReviewers.add(team);
      } else if (githubReviewerPattern.test(value)) {
        reviewers.add(value);
      }
    }
  }
  return { reviewers: [...reviewers], teamReviewers: [...teamReviewers] };
}

const linearKeyPattern = /\b([A-Z]{2,10}-\d{1,6})\b/g;
// Common uppercase prefixes in branches/PRs/specs that aren't Linear issue keys.
const ignoredLinearPrefixes = new Set(['UTF', 'HTTP', 'HTTPS', 'SHA', 'CVE', 'ISO', 'RFC', 'UTF8', 'AWS', 'GCP', 'SQL', 'TCP', 'UDP', 'TLS', 'SSL', 'JWT', 'API']);

/** Extracts plausible Linear issue identifiers (e.g. ENG-214) from branch names, PR titles, or text. */
export function extractLinearIssueKeys(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.toUpperCase().matchAll(linearKeyPattern)) {
    const key = match[1];
    const prefix = key.slice(0, key.indexOf('-'));
    if (!ignoredLinearPrefixes.has(prefix)) found.add(key);
  }
  return [...found];
}

/** A suggested GitHub user or organization team returned by the GitHub reviewer directory search. */
export type GithubDirectoryEntry = {
  value: string;
  label: string;
  detail?: string;
  avatarUrl?: string;
};

