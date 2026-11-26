// Your own headline on a Slack message or email: plain text with fields such as {repository}, filled from the event.
// Reno's own message (the evidence, the correction, the summary) always follows it, so a workflow can say things your
// way but can't misstate what Reno checked. Shared by the editor (fields, problems, preview) and delivery (filling).
import type { EventSubject } from './nodes';

export const messageFields = {
  workflow: { needs: undefined, label: 'This workflow’s name', sample: 'Force push alert' },
  workspace: { needs: undefined, label: 'The workspace', sample: 'Acme' },
  link: { needs: undefined, label: 'A link to it in Reno', sample: 'Open in Reno' },
  app: { needs: 'item', label: 'The app the agent used', sample: 'GitHub' },
  title: { needs: 'item', label: 'What the agent did', sample: 'Commented on a pull request' },
  where: { needs: 'item', label: 'Where it did it', sample: 'PR #42' },
  repository: { needs: 'item', label: 'The repository', sample: 'acme/web' },
  agent: { needs: 'item', label: 'The agent', sample: 'Claude Code' },
  claim: { needs: 'claim', label: 'What the agent claimed', sample: '#42 is merged' },
  result: { needs: 'claim', label: 'What Reno found', sample: 'Didn’t match' },
  correction: { needs: 'claim', label: 'Reno’s suggested correction', sample: 'Correction: #42 isn’t merged yet.' },
} as const satisfies Record<string, { needs?: EventSubject; label: string; sample: string }>;
export type MessageField = keyof typeof messageFields;
export type MessageValues = Partial<Record<MessageField, string>>;
/** A piece of a filled headline: text, or the link to Reno. */
export type MessageSegment = { text: string; link?: true };

const fieldPattern = /\{([a-z_]+)\}/g;
const isField = (name: string): name is MessageField => Object.hasOwn(messageFields, name);
/** The longest a field's value gets, so a long claim can't swallow the message. */
const valueLimit = 300;

/** The fields a workflow with this trigger can use. */
export const fieldsFor = (provides: EventSubject[]) =>
  (Object.keys(messageFields) as MessageField[]).filter((field) => {
    const needs: EventSubject | undefined = messageFields[field].needs;
    return !needs || provides.includes(needs);
  });

/** The first problem with a headline: a field Reno doesn't know, or one this trigger doesn't carry. */
export function messageProblem(text: string, provides: EventSubject[]): string | undefined {
  for (const [, name] of text.matchAll(fieldPattern)) {
    if (!isField(name)) return `Reno doesn’t know {${name}}. Use one of: ${fieldsFor(provides).map((field) => `{${field}}`).join(', ')}.`;
    const needs: EventSubject | undefined = messageFields[name].needs;
    if (needs && !provides.includes(needs)) return `{${name}} needs ${needs === 'claim' ? 'a claim' : needs === 'item' ? 'a captured action' : 'a session'}, and this workflow’s trigger doesn’t have one.`;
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
