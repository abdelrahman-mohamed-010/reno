import { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import { Button, Icon, IconButton, Menu, MenuContent, MenuItem, MenuPortal, MenuTrigger, Segmented, Textarea, type IconName } from '../primitives';
import { commentMarkdownExtensions, formatCommentSource, preservesCommentMarkdown, serializeCommentMarkdown, type CommentFormat } from './comment-markdown';
import { RichText } from './markdown';

const rawHtml = /<(?:!--|\/?[a-z][\w-]*(?:\s|\/?>))/i;
const editorProps = {
  attributes: { role: 'textbox', 'aria-label': 'Edit comment', 'aria-multiline': 'true', class: 'markdown commentEditorText commentEditorField' },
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
    {tools.map(({ mark, icon, label, run }, index) => <IconButton key={label} icon={icon} label={label} size="sm" className="aria-pressed:bg-panel-2"
      disabled={disabled} aria-pressed={source ? undefined : state?.active[index]}
      onMouseDown={(event) => event.preventDefault()} onClick={() => editor ? run(editor) : formatSource(mark)}/>)}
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
  return <div className="commentEditor">
    <div className="commentEditorBar">
      <Formatting editor={!markdown && visual ? editor : null} disabled={disabled || !markdown && !visual}
        source={markdown} formatSource={formatSource}/>
      <Segmented label="Editor view" value={tab} onChange={changeTab}
        options={[{ value: 'formatted', label: visual ? 'Formatted' : 'Preview' }, { value: 'markdown', label: 'Markdown' }]}/>
    </div>
    {markdown
      ? <Textarea ref={sourceInput} aria-label="Edit comment" aria-multiline="true" spellCheck={false} disabled={disabled} value={value}
        onChange={(event) => onChange(event.currentTarget.value)} className="commentEditorSource commentEditorField"/>
      : visual ? <EditorContent editor={editor} className="min-w-0"/>
        : <div className="commentEditorText">
          <p className="text-[length:var(--text-sm)] text-ink-3">Edit this formatting in Markdown.</p>
          <RichText>{value}</RichText>
        </div>}
  </div>;
}
