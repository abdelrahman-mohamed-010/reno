import type { Editor, JSONContent } from '@tiptap/react';
import { Markdown } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';

export const commentMarkdownExtensions = [
  StarterKit.configure({ link: { openOnClick: false }, horizontalRule: false, underline: false, trailingNode: false }),
  Markdown,
];

// Markdown's list indentation is added during serialization. Whitespace already present at the
// start of a list paragraph can make that paragraph move into the preceding nested list.
function trimListParagraphs(node: JSONContent) {
  for (const child of node.content ?? []) {
    const first = child.content?.[0];
    if (node.type === 'listItem' && child.type === 'paragraph' && first?.type === 'text' &&
        first.text && !first.marks?.some(({ type }) => type === 'code')) {
      first.text = first.text.replace(/^[ \t]+/, '');
      if (!first.text) child.content?.shift();
    }
    trimListParagraphs(child);
  }
}

export function serializeCommentMarkdown(editor: Editor) {
  if (!editor.markdown) return editor.getMarkdown();
  const doc = editor.getJSON();
  trimListParagraphs(doc);
  return editor.markdown.serialize(doc);
}

export function preservesCommentMarkdown(editor: Editor, source: string) {
  const serialized = serializeCommentMarkdown(editor);
  if (serialized.trimEnd() === source.trimEnd()) return true;
  const markdown = editor.markdown?.instance;
  if (!markdown) return false;
  const options = { async: false, gfm: true, breaks: true } as const;
  const render = (value: string) => markdown.parse(value, options).replace(/<(p|li)>[ \t]+/g, '<$1>');
  return render(serialized) === render(source);
}

export type CommentFormat = 'bold' | 'italic' | 'strike' | 'code' | 'blockquote' | 'bulletList' | 'orderedList' | 'paragraph' | `h${1 | 2 | 3 | 4 | 5 | 6}`;

const inlineMarkers = { bold: '**', italic: '_', strike: '~~', code: '`' } as const;

export function formatCommentSource(value: string, start: number, end: number, style: CommentFormat) {
  if (style === 'bold' || style === 'italic' || style === 'strike' || style === 'code') {
    const marker = inlineMarkers[style];
    const selected = value.slice(start, end);
    return { text: value.slice(0, start) + marker + selected + marker + value.slice(end), start: start + marker.length, end: end + marker.length };
  }
  const lineStart = start === 0 ? 0 : value.lastIndexOf('\n', start - 1) + 1;
  const newline = value.indexOf('\n', Math.max(start, end - 1));
  const lineEnd = newline === -1 ? value.length : newline;
  const lines = value.slice(lineStart, lineEnd).split('\n');
  let number = 0;
  const formatted = lines.map((line, index) => {
    if (!line.trim() && lines.length > 1) return line;
    if (style === 'blockquote') return `> ${line}`;
    if (style === 'orderedList' || style === 'bulletList') {
      return line.replace(/^(\s*)(?:[-+*]\s+|\d+[.)]\s+)?/, (_, indent: string) =>
        indent + (style === 'orderedList' ? `${++number}. ` : '- '));
    }
    if (index > 0) return line;
    const prefix = style === 'paragraph' ? '' : '#'.repeat(Number(style.slice(1))) + ' ';
    return line.replace(/^( {0,3})(?:#{1,6}[ \t]+|(?=.))?/, (_, indent: string) => indent + prefix);
  }).join('\n');
  return { text: value.slice(0, lineStart) + formatted + value.slice(lineEnd), start: lineStart, end: lineStart + formatted.length };
}
