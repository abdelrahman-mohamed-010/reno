import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RichText } from './markdown';

const render = (text: string) => renderToStaticMarkup(createElement(RichText, null, text));

describe('Markdown quotes', () => {
  it('shows a GitHub alert with its kind, without the marker', () => {
    const html = render('> [!IMPORTANT]\n> Staging checklist: the endpoint is already on staging.');
    expect(html).toContain('data-alert="important"');
    expect(html).toContain('Important</p>');
    expect(html).toContain('Staging checklist: the endpoint is already on staging.');
    expect(html).not.toContain('[!IMPORTANT]');
  });

  it('knows every kind, in any case, and leaves other quotes as quotes', () => {
    for (const kind of ['note', 'tip', 'warning', 'caution']) expect(render(`> [!${kind}]\n> Text`)).toContain(`data-alert="${kind}"`);
    expect(render('> Just a quote')).toBe('<div class="markdown"><blockquote>\n<p>Just a quote</p>\n</blockquote></div>');
    expect(render('> [!FYI] not a kind')).toContain('[!FYI]');
  });
});
