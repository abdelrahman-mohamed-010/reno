// Your own headline or custom intro on a Slack message or email: plain text with fields such as {repository} or
// {branch}, filled from the event. Reno's own message (the evidence, the correction, the session timeline, or the
// digest) always follows it, so a workflow can format things your way without misstating what Reno checked.
// Shared by the editor (fields, problems, preview) and delivery (filling).
import type { EventSubject } from './nodes';

type FieldSpec = {
  /** Which event subject(s) can supply this field. Absent means available on every trigger. */
  needs?: EventSubject | readonly EventSubject[];
  /** True for summary-only session fields that apply on session-end triggers, not single-action triggers. */
  sessionOnly?: true;
  label: string;
  sample: string;
};

export const messageFields = {
  workflow: { needs: undefined, label: 'This workflow’s name', sample: 'Force push alert' },
  workspace: { needs: undefined, label: 'The workspace', sample: 'Acme' },
  link: { needs: undefined, label: 'A link to it in Reno', sample: 'Open in Reno' },
  app: { needs: 'item', label: 'The app the agent used', sample: 'GitHub' },
  title: { needs: 'item', label: 'What the agent did', sample: 'Commented on a pull request' },
  where: { needs: 'item', label: 'Where it did it', sample: 'PR #42' },
  repository: { needs: ['item', 'session'], label: 'The repository', sample: 'acme/web' },
  agent: { needs: ['item', 'session'], label: 'The agent', sample: 'Claude Code' },
  branch: { needs: ['item', 'session'], label: 'The session’s branch', sample: 'fix/checkout' },
  action_count: { needs: 'session', sessionOnly: true, label: 'How many actions the session took', sample: '3' },
  attention_count: { needs: 'session', sessionOnly: true, label: 'Session actions needing attention', sample: '1' },
  duration: { needs: 'session', sessionOnly: true, label: 'How long the session ran', sample: '18m' },
  claim: { needs: 'claim', label: 'What the agent claimed', sample: '#42 is merged' },
  result: { needs: 'claim', label: 'What Reno found', sample: 'Didn’t match' },
  correction: { needs: 'claim', label: 'Reno’s suggested correction', sample: 'Correction: #42 isn’t merged yet.' },
} as const satisfies Record<string, FieldSpec>;
export type MessageField = keyof typeof messageFields;
export type MessageValues = Partial<Record<MessageField, string>>;
/** A piece of a filled headline: text, or the link to Reno. */
export type MessageSegment = { text: string; link?: true };

const fieldPattern = /\{([a-z_]+)\}/g;
const isField = (name: string): name is MessageField => Object.hasOwn(messageFields, name);
/** The longest a field's value gets, so a long claim can't swallow the message. */
const valueLimit = 300;

function fieldAllowed(field: MessageField, provides: EventSubject[]): boolean {
  const spec: FieldSpec = messageFields[field];
  if (spec.sessionOnly && provides.includes('item')) return false;
  if (!spec.needs) return true;
  const required = Array.isArray(spec.needs) ? spec.needs : [spec.needs];
  return required.some((subject) => provides.includes(subject));
}

function needLabel(spec: FieldSpec): string {
  if (spec.sessionOnly) return 'a session summary';
  if (!spec.needs) return '';
  if (Array.isArray(spec.needs)) {
    const names = spec.needs.map((subject) => subject === 'claim' ? 'a claim' : subject === 'item' ? 'a captured action' : 'a session');
    return names.join(' or ');
  }
  return spec.needs === 'claim' ? 'a claim' : spec.needs === 'item' ? 'a captured action' : 'a session';
}

/** The fields a workflow with this trigger can use. */
export const fieldsFor = (provides: EventSubject[]) =>
  (Object.keys(messageFields) as MessageField[]).filter((field) => fieldAllowed(field, provides));

/** The first problem with a headline: a field Reno doesn't know, or one this trigger doesn't carry. */
export function messageProblem(text: string, provides: EventSubject[]): string | undefined {
  for (const [, name] of text.matchAll(fieldPattern)) {
    if (!isField(name)) return `Reno doesn’t know {${name}}. Use one of: ${fieldsFor(provides).map((field) => `{${field}}`).join(', ')}.`;
    if (!fieldAllowed(name, provides)) {
      return `{${name}} needs ${needLabel(messageFields[name])}, and this workflow’s trigger doesn’t have one.`;
    }
  }
}

/** Fills a headline: each field becomes its value (empty when the event doesn't have it), and {link} the link to Reno. */
export function fillMessage(text: string, values: MessageValues): MessageSegment[] {
  const segments: MessageSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(fieldPattern)) {
    const name = match[1];
    segments.push({ text: text.slice(last, match.index) });
    if (name === 'link') segments.push({ text: messageFields.link.sample, link: true });
    else segments.push({ text: isField(name) ? (values[name] ?? '').slice(0, valueLimit) : match[0] });
    last = match.index + match[0].length;
  }
  segments.push({ text: text.slice(last) });
  return segments.filter((segment) => segment.text);
}

/** The headline as it would read with sample values, for the editor's preview. */
export const sampleMessage = (text: string) =>
  fillMessage(text, Object.fromEntries((Object.keys(messageFields) as MessageField[]).map((field) => [field, messageFields[field].sample])));

/** Formats a session duration concisely ("< 1m", "18m", "1h 30m", "2h"), or undefined when incomplete. */
export function formatSessionDuration(startedAt?: number, endedAt?: number): string | undefined {
  if (startedAt === undefined || endedAt === undefined || endedAt < startedAt) return undefined;
  const minutes = Math.floor((endedAt - startedAt) / 60_000);
  if (minutes < 1) return '< 1m';
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  if (!hours) return `${minutes}m`;
  return rem ? `${hours}h ${rem}m` : `${hours}h`;
}
