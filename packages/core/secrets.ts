// Keys and passwords in what an agent sent to people (a comment, a pull request, a Slack or Linear message). The
// collector looks before it redacts, on the person's machine, and sends only which kinds it found, never the key.
// Only formats a service puts on its own keys count, so ordinary text, hashes and IDs never do: a false "you leaked a
// key" costs more trust than a missed one. Looser shapes (`password = …`, long random strings) are still redacted from
// Reno's copy (index.ts), but never raise this warning.
import type { Action } from './index';

export const secretTypes = [
  'github', 'gitlab', 'slack', 'slack_webhook', 'anthropic', 'openai', 'google', 'aws', 'linear', 'stripe', 'npm', 'pypi',
  'sentry', 'resend', 'supabase', 'huggingface', 'sendgrid', 'notion', 'digitalocean', 'shopify', 'private_key', 'database_url',
] as const;
export type SecretType = typeof secretTypes[number];

/** What was found, said as a thing: "This comment contains a GitHub token." */
export const secretLabels: Record<SecretType, string> = {
  github: 'a GitHub token', gitlab: 'a GitLab token', slack: 'a Slack token', slack_webhook: 'a Slack webhook URL',
  anthropic: 'an Anthropic API key', openai: 'an OpenAI API key', google: 'a Google API key', aws: 'an AWS secret key',
  linear: 'a Linear API key', stripe: 'a Stripe live key', npm: 'an npm token', pypi: 'a PyPI token', sentry: 'a Sentry token',
  resend: 'a Resend API key', supabase: 'a Supabase key', huggingface: 'a Hugging Face token', sendgrid: 'a SendGrid API key',
  notion: 'a Notion token', digitalocean: 'a DigitalOcean token', shopify: 'a Shopify token', private_key: 'a private key',
  database_url: 'a database password',
};

/** Where to replace a key, for the services whose page for it is stable. The others say which service, without a link. */
export const secretRotateLinks: Partial<Record<SecretType, { label: string; href: string }>> = {
  github: { label: 'GitHub tokens', href: 'https://github.com/settings/tokens' },
  slack: { label: 'Slack apps', href: 'https://api.slack.com/apps' },
  slack_webhook: { label: 'Slack apps', href: 'https://api.slack.com/apps' },
  anthropic: { label: 'Anthropic API keys', href: 'https://console.anthropic.com/settings/keys' },
  openai: { label: 'OpenAI API keys', href: 'https://platform.openai.com/api-keys' },
  google: { label: 'Google Cloud credentials', href: 'https://console.cloud.google.com/apis/credentials' },
  aws: { label: 'AWS security credentials', href: 'https://console.aws.amazon.com/iam/home#/security_credentials' },
  stripe: { label: 'Stripe API keys', href: 'https://dashboard.stripe.com/apikeys' },
};

// Edges that stop a key from starting or ending inside a longer word.
const before = '(?<![A-Za-z0-9_])';
const after = '(?![A-Za-z0-9_])';
const format = (source: string) => new RegExp(`${before}${source}${after}`, 'g');

/** Text that only looks like a key: xxxx, 00000000, "your_token_here", an example from docs. */
const placeholder = /(.)\1{7,}|x{6,}|example|sample|placeholder|your|dummy|fake|redacted|changeme|<|>|\.\.\./i;
const looksReal = (key: string) => !placeholder.test(key);
/** For prefixes short enough to start an ordinary word (re_, hf_): the rest must look random, not like words. */
const mixed = (key: string) => /[A-Z]/.test(key) && /[a-z]/.test(key);
const lettersAndDigits = (key: string) => /[A-Za-z]/.test(key) && /\d/.test(key);

/**
 * `random`: what the key must also look like. `anyText`: skip the stand-in check, for a key whose real form has long
 * runs of one letter (an OpenSSH private key's AAAAAAAA).
 */
type Format = { type: SecretType; pattern: RegExp; random?: (key: string) => boolean; anyText?: true };

/** Each service's own key format. Every pattern is global, for redaction too. */
export const secretFormats: Format[] = [
  { type: 'github', pattern: format('gh[opsur]_[A-Za-z0-9]{36}') },
  { type: 'github', pattern: format('github_pat_[A-Za-z0-9]{20,}_[A-Za-z0-9]{50,}') },
  { type: 'gitlab', pattern: format('glpat-[A-Za-z0-9_-]{20,}') },
  { type: 'slack', pattern: format('xox[abprs]-\\d{6,}-[A-Za-z0-9-]{10,}') },
  { type: 'slack', pattern: format('xapp-\\d-[A-Z0-9]{6,}-\\d{6,}-[a-f0-9]{30,}') },
  { type: 'slack_webhook', pattern: /https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]{6,}\/B[A-Z0-9]{6,}\/[A-Za-z0-9]{20,}/g },
  { type: 'anthropic', pattern: format('sk-ant-(?:api|admin)\\d{2}-[A-Za-z0-9_-]{80,}') },
  { type: 'openai', pattern: format('sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{40,}') },
  // Older OpenAI keys carry "OpenAI" in base64 (T3BlbkFJ) in the middle.
  { type: 'openai', pattern: format('sk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}') },
  { type: 'google', pattern: format('AIza[A-Za-z0-9_-]{35}') },
  { type: 'linear', pattern: format('lin_api_[A-Za-z0-9]{40}') },
  { type: 'linear', pattern: format('lin_oauth_[a-f0-9]{64}') },
  // Live keys move real money; test keys (sk_test_) are only redacted.
  { type: 'stripe', pattern: format('[sr]k_live_[A-Za-z0-9]{24,}') },
  { type: 'npm', pattern: format('npm_[A-Za-z0-9]{36}') },
  // A PyPI token is a macaroon whose first bytes always say pypi.org.
  { type: 'pypi', pattern: format('pypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,}') },
  { type: 'sentry', pattern: format('sntrys_eyJ[A-Za-z0-9+/=_-]{40,}') },
  { type: 'sentry', pattern: format('sntryu_[a-f0-9]{64}') },
  { type: 'resend', pattern: format('re_[A-Za-z0-9]{6,12}_[A-Za-z0-9]{20,32}'), random: lettersAndDigits },
  { type: 'supabase', pattern: format('sbp_[a-f0-9]{40}') },
  { type: 'supabase', pattern: format('sb_secret_[A-Za-z0-9_-]{20,}') },
  { type: 'huggingface', pattern: format('hf_[A-Za-z]{34}'), random: mixed },
  { type: 'sendgrid', pattern: format('SG\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}') },
  { type: 'notion', pattern: format('ntn_\\d{11}[A-Za-z0-9]{35}') },
  { type: 'digitalocean', pattern: format('do[opr]_v1_[a-f0-9]{64}') },
  { type: 'shopify', pattern: format('shp(?:at|ss|ca|pa)_[a-fA-F0-9]{32}') },
  // The key itself, not the header alone that docs show.
  { type: 'private_key', pattern: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----\s+[A-Za-z0-9+/=\s]{64,}/g, anyText: true },
];

/** An AWS access key ID is not a secret by itself; with its 40-character secret key next to it, it is. */
const awsKeyId = /(?<![A-Z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])/;
const awsSecret = /(?<![A-Za-z0-9/+=])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/g;

/**
 * A database URL with a password in it, on a host others can reach. Not a local or Docker one (no dot in its name), and
 * not a password docs use as a stand-in ("password", "****", "${PASSWORD}").
 */
const databaseUrl = /(?<![A-Za-z0-9+.-])(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^\s:@/]+:([^\s@/]+)@([^\s/:?#@]+)/gi;
const standInPassword = /^(?:pass(?:word)?|secret|changeme|admin|root|postgres|mysql|redis|test|\*+|x+|\.+|\[redacted\]|<[^>]*>|\$\{?\w+\}?|%[\w]+%|\{\{[^}]*\}\})$/i;
const localHost = /^(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[?::1\]?|host\.docker\.internal|[^.]+)$/i;

/** The kinds of key in a text the agent sent to people, each once, in the order of `secretTypes`. */
export function findSecrets(text: string | undefined): SecretType[] {
  if (!text) return [];
  const found = new Set<SecretType>();
  for (const { type, pattern, random, anyText } of secretFormats) {
    if (found.has(type)) continue;
    for (const [key] of text.matchAll(pattern)) {
      if ((anyText || looksReal(key)) && (!random || random(key))) {
        found.add(type);
        break;
      }
    }
  }
  if (awsKeyId.test(text) && [...text.matchAll(awsSecret)].some(([key]) => /[A-Z]/.test(key) && /[a-z]/.test(key) && /\d/.test(key) && looksReal(key))) {
    found.add('aws');
  }
  for (const [, password, host] of text.matchAll(databaseUrl)) {
    if (!standInPassword.test(safely(password)) && !localHost.test(host) && !placeholder.test(host)) {
      found.add('database_url');
      break;
    }
  }
  return secretTypes.filter((type) => found.has(type));
}

function safely(value: string) {
  try { return decodeURIComponent(value); } catch { return value; }
}

/** What found keys read as: "a GitHub token", "a GitHub token and a Slack token", "a GitHub token and 2 other keys". */
export function secretText(types: readonly SecretType[]) {
  const labels = types.map((type) => secretLabels[type]);
  if (labels.length <= 2) return labels.join(' and ');
  return `${labels[0]} and ${labels.length - 1} other keys`;
}

/**
 * Whether people may have seen a key the agent sent: the write went through, or Reno can't tell it didn't. A write
 * Reno is sure failed posted nothing, even if the agent later posted it again (that item has its own warning).
 */
export const postedSecret = (item: Pick<Action, 'secretTypes' | 'result' | 'resultUnsure'>) =>
  Boolean(item.secretTypes?.length) && (item.result !== 'error' || item.resultUnsure === true);
