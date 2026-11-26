import { useRef, useState, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import { Icon, IconButton, Textarea, type IconName } from '../primitives';

// GitHub's alerts: a quote that starts with [!NOTE], [!TIP], [!IMPORTANT], [!WARNING] or [!CAUTION].
const alerts: Record<string, { title: string; icon: IconName }> = {
  note: { title: 'Note', icon: 'info' }, tip: { title: 'Tip', icon: 'tip' }, important: { title: 'Important', icon: 'alert' },
  warning: { title: 'Warning', icon: 'attention' }, caution: { title: 'Caution', icon: 'bad' },
};
type MarkdownNode = { type: string; value?: string; children?: MarkdownNode[]; data?: { hProperties?: Record<string, unknown> } };

/** Marks such quotes with their kind and removes the marker, so they show as GitHub shows them. */
function remarkAlerts() {
  const walk = (node: MarkdownNode) => {
    for (const child of node.children ?? []) {
      const text = child.type === 'blockquote' && child.children?.[0]?.type === 'paragraph' ? child.children[0].children?.[0] : undefined;
      const marker = text?.type === 'text' ? /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\r?\n|$)/i.exec(text.value ?? '') : null;
      if (text && marker) {
        text.value = text.value!.slice(marker[0].length);
        const first = child.children![0];
        if (!text.value) first.children!.shift();
        if (!first.children!.length) child.children!.shift();
        child.data = { ...child.data, hProperties: { ...child.data?.hProperties, dataAlert: marker[1].toLowerCase() } };
      }
      walk(child);
    }
  };
  return walk;
}

/** A code block, as Slack and GitHub show one: on a tint, no frame, with Copy when you point at it (always on touch). */
function CodeBlock({ children }: { children?: ReactNode }) {
  const block = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const copy = () => {
    const text = block.current?.textContent ?? '';
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }, () => undefined);
  };
  return <div className="mdCode">
    <pre ref={block}>{children}</pre>
    <IconButton icon={copied ? 'check' : 'copy'} label={copied ? 'Copied' : 'Copy code'} size="sm" className="mdCodeCopy" onClick={copy}/>
  </div>;
}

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
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  input: ({ checked }) => <input type="checkbox" checked={Boolean(checked)} disabled readOnly aria-label={checked ? 'Done' : 'Not done'}/>,
  blockquote: ({ node, children }) => {
    const alert = alerts[String(node?.properties?.dataAlert ?? '')];
    if (!alert) return <blockquote>{children}</blockquote>;
    return <div className="mdAlert" data-alert={String(node?.properties?.dataAlert)} role="note">
      <p className="mdAlertTitle"><Icon name={alert.icon} size={15}/>{alert.title}</p>
      {children}
    </div>;
  },
};
// Alerts are read before remark-breaks turns the line break after the marker into its own node.
const plugins = [remarkGfm, remarkAlerts, remarkBreaks];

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

