// A workspace's own secret formats, hidden on the server like the built-in ones: a prefix ("acme_live_" and the token
// after it) or exact text ("internal.acme.corp"). No regular expressions: one written badly could hang capture, and
// these two cover internal key formats and private hostnames.

export type RedactionMode = 'prefix' | 'exact';

export type RedactionRule = {
  pattern: string;
  mode: RedactionMode;
  label?: string;
};

export const maxRedactionRules = 30;
export const maxRedactionPatternLength = 120;
export const minRedactionPatternLength = 4;

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function validateRedactionRule(rule: RedactionRule): string | null {
  const pattern = rule.pattern.trim();
  if (rule.mode !== 'prefix' && rule.mode !== 'exact') return 'Choose Starts with or Exact text.';
  if (pattern.length < minRedactionPatternLength) return `Use at least ${minRedactionPatternLength} characters, so it doesn’t hide ordinary words.`;
  if (pattern.length > maxRedactionPatternLength) return `Use ${maxRedactionPatternLength} characters or fewer.`;
  if (/\s/.test(pattern)) return 'Leave out spaces: a key or a hostname has none.';
  if (rule.label && rule.label.trim().length > 60) return 'Keep the label to 60 characters.';
  return null;
}

/** Linear-time patterns only: an escaped literal, followed for a prefix by the token's characters. */
export function compileRedactionRule(rule: RedactionRule): RegExp | null {
  if (validateRedactionRule(rule)) return null;
  const literal = escapeRegex(rule.pattern.trim());
  return rule.mode === 'prefix' ? new RegExp(`${literal}[A-Za-z0-9._:/+=~-]*`, 'g') : new RegExp(literal, 'gi');
}

export function applyRedactionRules(value: string, rules?: RedactionRule[]): string {
  if (!rules?.length || !value) return value;
  let result = value;
  for (const rule of rules) {
    const compiled = compileRedactionRule(rule);
    if (compiled) result = result.replace(compiled, '[redacted]');
  }
  return result;
}
