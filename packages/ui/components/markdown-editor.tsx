import { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import { Button, Icon, Menu, MenuContent, MenuItem, MenuPortal, MenuTrigger, Textarea, type IconName } from '../primitives';
import { commentMarkdownExtensions, formatCommentSource, preservesCommentMarkdown, serializeCommentMarkdown, type CommentFormat } from './comment-markdown';
import { RichText } from './markdown';

const rawHtml = /<(?:!--|\/?[a-z][\w-]*(?:\s|\/?>))/i;
const editorProps = {
  attributes: {
    role: 'textbox', 'aria-label': 'Edit comment', 'aria-multiline': 'true',
    class: 'markdown min-h-28 px-3 py-2 outline-none wrap-anywhere [&_h1]:text-xl [&_h2]:text-lg [&_h3]:text-base [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold',
  },
};
const tools = [
  { mark: 'bold', icon: 'bold', label: 'Bold', run: (editor: Editor) => editor.chain().focus().toggleBold().run() },
  { mark: 'italic', icon: 'italic', label: 'Italic', run: (editor: Editor) => editor.chain().focus().toggleItalic().run() },
  { mark: 'strike', icon: 'strike', label: 'Strikethrough', run: (editor: Editor) => editor.chain().focus().toggleStrike().run() },
  { mark: 'code', icon: 'code', label: 'Inline code', run: (editor: Editor) => editor.chain().focus().toggleCode().run() },
  { mark: 'blockquote', icon: 'quote', label: 'Quote', run: (editor: Editor) => editor.chain().focus().toggleBlockquote().run() },
  { mark: 'bulletList', icon: 'bulletList', label: 'Bulleted list', run: (editor: Editor) => editor.chain().focus().toggleBulletList().run() },
  { mark: 'orderedList', icon: 'orderedList', label: 'Numbered list', run: (editor: Editor) => editor.chain().focus().toggleOrderedList().run() },
] satisfies { mark: CommentFormat; icon: IconName; label: string; run: (editor: Editor) => boolean }[];
const headingLevels = [1, 2, 3, 4, 5, 6] as const;

function Formatting({ editor, disabled, source, formatSource }: {
  editor: Editor | null; disabled: boolean; source: boolean; formatSource: (style: CommentFormat) => void;
}) {
  const state = useEditorState({ editor, selector: ({ editor }) => editor ? {
    heading: editor.getAttributes('heading').level,
    active: tools.map(({ mark }) => editor.isActive(mark)),
  } : null });
  const textStyle = state?.heading ? `Heading ${state.heading}` : 'Text style';
  return <div className="flex min-w-0 flex-wrap items-center gap-0.5" role="group" aria-label="Format comment">
    <Menu modal={false}>
      <MenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm" aria-label="Text style" disabled={disabled}>
          {textStyle}<Icon name="down" size={12}/>
        </Button>
      </MenuTrigger>
      <MenuPortal><MenuContent align="start" sideOffset={4} className="uiSelectContent min-w-36">
        <MenuItem className="uiSelectItem" onSelect={() => editor ? editor.chain().focus().setParagraph().run() : formatSource('paragraph')}>
          Normal text
        </MenuItem>
        {headingLevels.map((level) => <MenuItem key={level} className="uiSelectItem"
          onSelect={() => editor ? editor.chain().focus().setHeading({ level }).run() : formatSource(`h${level}`)}>
          Heading {level}
        </MenuItem>)}
      </MenuContent></MenuPortal>
    </Menu>
    {tools.map(({ mark, icon, label, run }, index) => <Button key={label} size="sm" variant="ghost" className="uiIconButton aria-pressed:bg-panel-2"
      type="button" disabled={disabled} aria-label={label} aria-pressed={source ? undefined : state?.active[index]} title={label}
      onMouseDown={(event) => event.preventDefault()} onClick={() => editor ? run(editor) : formatSource(mark)}>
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
  const sourceInput = useRef<HTMLTextAreaElement>(null);
  const hasHtml = rawHtml.test(initial);
  const editor = useEditor({
    extensions: commentMarkdownExtensions, content: hasHtml ? '' : initial, contentType: 'markdown', editorProps, immediatelyRender: false,
    onCreate: ({ editor }) => {
      const supported = !hasHtml && preservesCommentMarkdown(editor, initial);
      setVisual(supported);
      if (!supported) setTab('markdown');
    },
    onUpdate: ({ editor }) => onChange(serializeCommentMarkdown(editor)),
  });
  useEffect(() => { editor?.setEditable(!disabled, false); }, [editor, disabled]);
  useEffect(() => { if (visual && tab === 'formatted') editor?.commands.focus('end'); }, [editor, visual, tab]);
  if (!editor || visual === undefined) return <p className="px-3 py-2 text-ink-3" role="status">Loading editor…</p>;
  const changeTab = (next: string) => {
    if (next === 'formatted' && tab === 'markdown') {
      const parsed = !rawHtml.test(value) && editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false });
      setVisual(parsed && preservesCommentMarkdown(editor, value));
    }
    setTab(next);
  };
  const markdown = tab === 'markdown';
  const formatSource = (style: CommentFormat) => {
    const input = sourceInput.current;
    if (!input) return;
    const formatted = formatCommentSource(value, input.selectionStart, input.selectionEnd, style);
    onChange(formatted.text);
    requestAnimationFrame(() => { input.focus(); input.setSelectionRange(formatted.start, formatted.end); });
  };
  return <div className="min-w-0">
    <div className="flex items-start justify-between gap-2 border-b border-line px-2 py-1">
      <Formatting editor={!markdown && visual ? editor : null} disabled={disabled || !markdown && !visual}
        source={markdown} formatSource={formatSource}/>
      <div className="flex shrink-0 items-center gap-0.5 border-l border-line pl-2" role="group" aria-label="Editor view">
        <Button variant="ghost" size="sm" type="button" className="uiIconButton aria-pressed:bg-panel-2"
          aria-label={visual ? 'Rich text' : 'Preview'} title={visual ? 'Rich text' : 'Preview'}
          aria-pressed={!markdown} onClick={() => changeTab('formatted')}><Icon name="preview" size={15}/></Button>
        <Button variant="ghost" size="sm" type="button" className="uiIconButton aria-pressed:bg-panel-2"
          aria-label="Markdown" title="Markdown" aria-pressed={markdown} onClick={() => changeTab('markdown')}><Icon name="terminal" size={15}/></Button>
      </div>
    </div>
    {markdown
      ? <Textarea ref={sourceInput} aria-label="Edit comment" aria-multiline="true" spellCheck={false} disabled={disabled} value={value}
        onChange={(event) => onChange(event.currentTarget.value)} className="min-h-28 rounded-none border-0 py-2 font-mono text-sm"/>
      : visual ? <EditorContent editor={editor} className="min-w-0 focus-within:ring-1 focus-within:ring-inset focus-within:ring-line"/>
        : <div className="min-h-28 px-3 py-2">
        <p className="mb-2 text-sm text-ink-3">Edit this formatting in Markdown.</p>
        <RichText>{value}</RichText>
        </div>}
  </div>;
}
