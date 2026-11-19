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
] satisfies { mark: string; icon: IconName; label: string; run: (editor: Editor) => boolean }[];

function Formatting({ editor, disabled }: { editor: Editor; disabled: boolean }) {
  const active = useEditorState({ editor, selector: ({ editor }) => tools.map(({ mark }) => editor.isActive(mark)) });
  return <div className="flex items-center gap-0.5 border-b border-line px-2 py-1" role="group" aria-label="Format comment">
    {tools.map(({ icon, label, run }, index) => <Button key={label} size="sm" variant="ghost" className="uiIconButton aria-pressed:bg-panel-2"
      type="button" disabled={disabled} aria-label={label} aria-pressed={active[index]}
      onMouseDown={(event) => event.preventDefault()} onClick={() => run(editor)}>
      <Icon name={icon} size={15}/>
    </Button>)}
  </div>;
}

export default function MarkdownEditor({ value, onChange, disabled = false }: {
  value: string; onChange: (value: string) => void; disabled?: boolean;
}) {
  const [initial] = useState(value);
  const [mode, setMode] = useState<'visual' | 'source' | 'source-only'>();
  const [tab, setTab] = useState('write');
  const hasHtml = rawHtml.test(initial);
  const editor = useEditor({
    extensions, content: hasHtml ? '' : initial, contentType: 'markdown', editorProps, immediatelyRender: false,
    // Use the source when the visual editor can't round-trip the original Markdown.
    onCreate: ({ editor }) => setMode(!hasHtml && editor.getMarkdown().trimEnd() === initial.trimEnd() ? 'visual' : 'source-only'),
    onUpdate: ({ editor }) => onChange(editor.getMarkdown()),
  });
  useEffect(() => { editor?.setEditable(!disabled, false); }, [editor, disabled]);
  useEffect(() => { if (mode === 'visual') editor?.commands.focus('end'); }, [editor, mode]);
  if (!editor || !mode) return <p className="px-3 py-2 text-ink-3" role="status">Loading editor…</p>;
  const visual = mode === 'visual';
  const changeVisual = () => {
    if (visual) { setMode('source'); return; }
    if (rawHtml.test(value)) { setMode('source-only'); return; }
    editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false });
    setMode(editor.getMarkdown().trimEnd() === value.trimEnd() ? 'visual' : 'source-only');
  };
  return <Tabs.Root value={tab} onValueChange={setTab} className="min-w-0">
    <div className="flex items-center justify-between gap-2 border-b border-line px-2 py-1">
      <Tabs.List aria-label="Comment editor view" className="flex items-center gap-1">
        {['Write', 'Preview'].map((label) => <Tabs.Trigger key={label} value={label.toLowerCase()} asChild>
          <Button variant="ghost" size="sm" type="button" className="data-[state=active]:bg-panel-2 data-[state=active]:font-semibold">{label}</Button>
        </Tabs.Trigger>)}
      </Tabs.List>
      {tab === 'write' && mode !== 'source-only' && <Button variant="ghost" size="sm" type="button" disabled={disabled} onClick={changeVisual}>
        {visual ? 'Markdown' : 'Rich text'}
      </Button>}
    </div>
    <Tabs.Content value="write" forceMount className="data-[state=inactive]:hidden">
      {visual ? <>
        <Formatting editor={editor} disabled={disabled}/>
        <EditorContent editor={editor} className="min-w-0 focus-within:ring-1 focus-within:ring-inset focus-within:ring-line"/>
      </> : <Textarea aria-label="Edit comment" aria-multiline="true" spellCheck={false} disabled={disabled} value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        className="min-h-28 rounded-none border-0 py-2 font-mono text-sm"/>}
    </Tabs.Content>
    <Tabs.Content value="preview" className="min-h-28 px-3 py-2">
      {value.trim() ? <RichText>{value}</RichText> : <p className="text-ink-3">Your comment preview will appear here.</p>}
    </Tabs.Content>
  </Tabs.Root>;
}
