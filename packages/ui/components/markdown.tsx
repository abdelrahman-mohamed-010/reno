import Markdown, { type Components } from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import { Textarea } from '../primitives';

// Agent-written text is untrusted: raw HTML is never rendered (react-markdown escapes it), only safe link
// protocols are kept (react-markdown's default), and remote images are never loaded, so a comment can't track readers.
const components: Components = {
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>,
  img: ({ src, alt }) => typeof src === 'string' && src
    ? <a href={src} target="_blank" rel="noreferrer noopener">{alt || 'Image'}</a> : <>{alt}</>,
  // Headings in a comment are emphasis, not page structure.
  h1: ({ children }) => <p className="mdHeading">{children}</p>,
  h2: ({ children }) => <p className="mdHeading">{children}</p>,
  h3: ({ children }) => <p className="mdHeading">{children}</p>,
  h4: ({ children }) => <p className="mdHeading">{children}</p>,
  h5: ({ children }) => <p className="mdHeading">{children}</p>,
  h6: ({ children }) => <p className="mdHeading">{children}</p>,
  table: ({ children }) => <div className="mdTable"><table>{children}</table></div>,
  input: ({ checked }) => <input type="checkbox" checked={Boolean(checked)} disabled readOnly aria-label={checked ? 'Done' : 'Not done'}/>,
};
const plugins = [remarkGfm, remarkBreaks];

/** Renders Markdown written by an agent (comments, messages, pull request descriptions) in Reno's design. */
export function RichText({ children }: { children: string }) {
  return <div className="markdown"><Markdown remarkPlugins={plugins} components={components}>{children}</Markdown></div>;
}

/** Editing a Slack message in Slack's own formatting, which isn't Markdown: *bold*, _italic_, ~strike~. */
export function SlackTextEditor({ value, onChange, disabled = false }: { value: string; onChange: (value: string) => void; disabled?: boolean }) {
  return <div className="commentEditor">
    <p className="commentEditorBar commentEditorHint">
      Slack formatting: <code>*bold*</code> <code>_italic_</code> <code>~strike~</code> <code>{'`code`'}</code> <code>&gt; quote</code>
    </p>
    <Textarea aria-label="Edit message" aria-multiline="true" value={value} disabled={disabled}
      onChange={(event) => onChange(event.currentTarget.value)} className="commentEditorSource commentEditorPlain commentEditorField"/>
  </div>;
}

