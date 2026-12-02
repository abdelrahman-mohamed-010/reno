import { Editor } from '@tiptap/react';
import { describe, expect, it } from 'vitest';
import { commentMarkdownExtensions, formatCommentSource, keepsCommentContent, preservesCommentMarkdown, serializeCommentMarkdown } from './comment-markdown';

describe('rich comment Markdown', () => {
  it('applies text style and numbering to Markdown selections', () => {
    expect(formatCommentSource('Title\nBody', 0, 5, 'h2').text).toBe('## Title\nBody');
    expect(formatCommentSource('## Title\nBody', 3, 8, 'paragraph').text).toBe('Title\nBody');
    expect(formatCommentSource('Intro\n- First\n- Second\nEnd', 6, 22, 'orderedList').text).toBe('Intro\n1. First\n2. Second\nEnd');
    expect(formatCommentSource('A note', 2, 6, 'bold').text).toBe('A **note**');
  });
  it.each([3, 4])('keeps a paragraph with %i spaces after a nested list in the parent item', (spaces) => {
    const source = [
      'Three questions before we start:',
      '',
      '1. **Build now or wait?** Decide when to start.',
      '',
      '2. **Release order.** Keep the staged release first.',
      '',
      '3. **Next steps.** Two options:',
      '   - **a.** Keep the current behavior.',
      '   - **b.** Change it in the next release.',
      '',
      `${' '.repeat(spaces)}I lean to **a.** Keep the timeline.`,
    ].join('\n');
    const editor = new Editor({ element: null, extensions: commentMarkdownExtensions, content: source, contentType: 'markdown' });
    try {
      expect(preservesCommentMarkdown(editor, source)).toBe(true);
      const saved = serializeCommentMarkdown(editor);
      const preview = editor.markdown!.instance.parse(saved, { async: false });
      expect(preview).toMatch(/<\/ul>\n<p> *I lean to <strong>a\.<\/strong> Keep the timeline\.<\/p>/);
    } finally { editor.destroy(); }
  });

  it('keeps screenshots in a comment as images, and saves them back as the same Markdown', () => {
    const source = [
      'Saved views, ready for review.',
      '',
      '1. **Opens on Prospects.** The tabs sit in one row.',
      '![landing.png](https://uploads.example.com/acme/landing.png)',
      '',
      '2. **Filters panel.** One row per filter.',
      '![filters.png](https://uploads.example.com/acme/filters.png "Filters")',
    ].join('\n');
    const editor = new Editor({ element: null, extensions: commentMarkdownExtensions, content: source, contentType: 'markdown' });
    try {
      expect(keepsCommentContent(editor, source)).toBe(true);
      const saved = serializeCommentMarkdown(editor);
      expect(saved).toContain('![landing.png](https://uploads.example.com/acme/landing.png)');
      expect(saved).toContain('![filters.png](https://uploads.example.com/acme/filters.png "Filters")');
    } finally { editor.destroy(); }
  });

  it('says when the editor would drop content, such as a table, and not when only formatting changes', () => {
    const table = 'Release status:\n\n| Name | Status |\n| --- | --- |\n| Checkout | Ready |';
    const tableEditor = new Editor({ element: null, extensions: commentMarkdownExtensions, content: table, contentType: 'markdown' });
    const tidy = 'Notes:\n* first\n* second';
    const tidyEditor = new Editor({ element: null, extensions: commentMarkdownExtensions, content: tidy, contentType: 'markdown' });
    try {
      expect(keepsCommentContent(tableEditor, table)).toBe(false);
      expect(keepsCommentContent(tidyEditor, tidy)).toBe(true);
    } finally { tableEditor.destroy(); tidyEditor.destroy(); }
  });

  it('keeps Markdown-only content out of the rich editor', () => {
    const source = 'Release status:\n\n| Name | Status |\n| --- | --- |\n| Checkout | Ready |';
    const editor = new Editor({ element: null, extensions: commentMarkdownExtensions, content: source, contentType: 'markdown' });
    try { expect(preservesCommentMarkdown(editor, source)).toBe(false); }
    finally { editor.destroy(); }
  });
});
