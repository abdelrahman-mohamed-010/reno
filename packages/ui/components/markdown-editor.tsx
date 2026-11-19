import { useEffect, useState } from 'react';
import { Tabs } from 'radix-ui';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import { Markdown } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import { Button, Icon, Textarea, type IconName } from '../primitives';
import { RichText } from './markdown';

const extensions = [StarterKit.configure({ link: { openOnClick: false }, heading: false, horizontalRule: false, underline: false }), Markdown];
const rawHtml = /<(?:!--|\/?[a-z][\w-]*(?:\s|\/?>))/i;
const editorProps = {
  attributes: {
    role: 'textbox', 'aria-label': 'Edit comment', 'aria-multiline': 'true',
    class: 'markdown min-h-28 px-3 py-2 outline-none wrap-anywhere',
  },
};
const tools = [
  { mark: 'bold', icon: 'bold', label: 'Bold', run: (editor: Editor) => editor.chain().focus().toggleBold().run() },
  { mark: 'italic', icon: 'italic', label: 'Italic', run: (editor: Editor) => editor.chain().focus().toggleItalic().run() },
  { mark: 'code', icon: 'code', label: 'Inline code', run: (editor: Editor) => editor.chain().focus().toggleCode().run() },
  { mark: 'bulletList', icon: 'bulletList', label: 'Bulleted list', run: (editor: Editor) => editor.chain().focus().toggleBulletList().run() },
  { mark: 'orderedList', icon: 'orderedList', label: 'Numbered list', run: (editor: Editor) => editor.chain().focus().toggleOrderedList().run() },
] satisfies { mark: string; icon: IconName; label: string; run: (editor: Editor) => boolean }[];

function preservesMarkdown(editor: Editor, source: string) {
  const rendered = editor.getMarkdown();
  if (rendered.trimEnd() === source.trimEnd()) return true;
  const markdown = editor.markdown?.instance;
  const options = { async: false, gfm: true, breaks: true } as const;
  // List spacing and equivalent Markdown syntax can differ while rendering to the same content.
  return Boolean(markdown && markdown.parse(rendered, options) === markdown.parse(source, options));
}

function Formatting({ editor, disabled }: { editor: Editor; disabled: boolean }) {
  const active = useEditorState({ editor, selector: ({ editor }) => tools.map(({ mark }) => editor.isActive(mark)) });
  return <div className="flex items-center gap-0.5 border-b border-line px-2 py-1" role="group" aria-label="Format comment">
    {tools.map(({ icon, label, run }, index) => <Button key={label} size="sm" variant="ghost" className="uiIconButton aria-pressed:bg-panel-2"
      type="button" disabled={disabled} aria-label={label} aria-pressed={active[index]} title={label}
      onMouseDown={(event) => event.preventDefault()} onClick={() => run(editor)}>
      <Icon name={icon} size={15}/>
    </Button>)}
  </div>;
}

export default function MarkdownEditor({ value, onChange, disabled = false }: {
  value: string; onChange: (value: string) => void; disabled?: boolean;
}) {
  const [initial] = useState(value);
  const [visual, setVisual] = useState<boolean>();
  const [tab, setTab] = useState('formatted');
  const hasHtml = rawHtml.test(initial);
  const editor = useEditor({
    extensions, content: hasHtml ? '' : initial, contentType: 'markdown', editorProps, immediatelyRender: false,
    onCreate: ({ editor }) => {
      const supported = !hasHtml && preservesMarkdown(editor, initial);
      setVisual(supported);
      if (!supported) setTab('markdown');
    },
    onUpdate: ({ editor }) => onChange(editor.getMarkdown()),
  });
  useEffect(() => { editor?.setEditable(!disabled, false); }, [editor, disabled]);
  useEffect(() => { if (visual && tab === 'formatted') editor?.commands.focus('end'); }, [editor, visual, tab]);
  if (!editor || visual === undefined) return <p className="px-3 py-2 text-ink-3" role="status">Loading editor…</p>;
  const changeTab = (next: string) => {
    if (next === 'formatted' && tab === 'markdown') {
      const parsed = !rawHtml.test(value) && editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false });
      setVisual(parsed && preservesMarkdown(editor, value));
    }
    setTab(next);
  };
  const views = [{ value: 'formatted', label: visual ? 'Rich text' : 'Preview' }, { value: 'markdown', label: 'Markdown' }];
  return <Tabs.Root value={tab} onValueChange={changeTab} activationMode="manual" className="min-w-0">
    <Tabs.List aria-label="Comment editor view" className="flex items-center gap-1 border-b border-line px-2 py-1">
      {views.map(({ value, label }) => <Tabs.Trigger key={value} value={value} asChild>
        <Button variant="ghost" size="sm" type="button" className="data-[state=active]:bg-panel-2 data-[state=active]:font-semibold">{label}</Button>
      </Tabs.Trigger>)}
    </Tabs.List>
    <Tabs.Content value="formatted" forceMount className="data-[state=inactive]:hidden">
      {visual ? <>
        <Formatting editor={editor} disabled={disabled}/>
        <EditorContent editor={editor} className="min-w-0 focus-within:ring-1 focus-within:ring-inset focus-within:ring-line"/>
      </> : <div className="min-h-28 px-3 py-2">
        <p className="mb-2 text-sm text-ink-3">Edit this formatting in Markdown.</p>
        <RichText>{value}</RichText>
      </div>}
    </Tabs.Content>
    <Tabs.Content value="markdown">
      <Textarea aria-label="Edit comment" aria-multiline="true" spellCheck={false} disabled={disabled} value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        className="min-h-28 rounded-none border-0 py-2 font-mono text-sm"/>
    </Tabs.Content>
  </Tabs.Root>;
}
