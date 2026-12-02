import { useEffect, useState } from 'react';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import { Button, Icon, IconButton, Menu, MenuContent, MenuItem, MenuPortal, MenuTrigger, type IconName } from '../primitives';
import { commentMarkdownExtensions, keepsCommentContent, preservesCommentMarkdown, serializeCommentMarkdown, type CommentFormat } from './comment-markdown';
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

function Formatting({ editor, disabled }: { editor: Editor; disabled: boolean }) {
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
        <MenuItem className="uiSelectItem" onSelect={() => editor.chain().focus().setParagraph().run()}>
          Normal text
        </MenuItem>
        {headingLevels.map((level) => <MenuItem key={level} className="uiSelectItem"
          onSelect={() => editor.chain().focus().setHeading({ level }).run()}>
          Heading {level}
        </MenuItem>)}
      </MenuContent></MenuPortal>
    </Menu>
    {tools.map(({ icon, label, run }, index) => <IconButton key={label} icon={icon} label={label} size="sm" className="aria-pressed:bg-panel-2"
      disabled={disabled} aria-pressed={state?.active[index]}
      onMouseDown={(event) => event.preventDefault()} onClick={() => run(editor)}/>)}
  </div>;
}

/**
 * Editing a comment the way Linear does: always the formatted text, with a toolbar for headings, lists and marks, never
 * raw Markdown. When the editor can't keep the comment's formatting exactly (soft line breaks, unusual list markers), it
 * still edits and says that saving may tidy it. Only raw HTML, which the editor would drop, can't be edited here.
 */
export default function MarkdownEditor({ value, onChange, onEditable, disabled = false }: {
  value: string; onChange: (value: string) => void; disabled?: boolean;
  /** Called once the editor knows whether it can edit this comment here (false only for raw HTML). */
  onEditable?: (editable: boolean) => void;
}) {
  const [initial] = useState(value);
  const [state, setState] = useState<'exact' | 'tidies' | 'loses'>();
  const hasHtml = rawHtml.test(initial);
  const editor = useEditor({
    extensions: commentMarkdownExtensions, content: hasHtml ? '' : initial, contentType: 'markdown', editorProps, immediatelyRender: false,
    onCreate: ({ editor }) => {
      // Formatting may change on save; content never may. Raw HTML, or anything the editor can't hold (a table), stays read-only.
      const next = hasHtml || !keepsCommentContent(editor, initial) ? 'loses' : preservesCommentMarkdown(editor, initial) ? 'exact' : 'tidies';
      setState(next);
      onEditable?.(next !== 'loses');
    },
    onUpdate: ({ editor }) => onChange(serializeCommentMarkdown(editor)),
  });
  useEffect(() => { editor?.setEditable(!disabled, false); }, [editor, disabled]);
  useEffect(() => { if (state && state !== 'loses') editor?.commands.focus('end'); }, [editor, state]);
  // The moment before the editor is ready looks like the editor: the same text, formatted, under an empty toolbar row.
  if (!editor || state === undefined) return <div className="commentEditor" aria-busy="true">
    <div className="commentEditorBar" aria-hidden="true"><span className="h-[26px]"/></div>
    <div className="commentEditorText"><RichText>{value}</RichText></div>
  </div>;
  if (state === 'loses') return <div className="commentEditor">
    <div className="commentEditorText">
      <p className="text-[length:var(--text-sm)] text-ink-3" role="status">
        This comment has {hasHtml ? 'HTML' : 'content, such as a table,'} that Reno’s editor would drop. Edit it where it was posted.
      </p>
      <RichText>{value}</RichText>
    </div>
  </div>;
  return <div className="commentEditor">
    <div className="commentEditorBar">
      <Formatting editor={editor} disabled={disabled}/>
    </div>
    {state === 'tidies' && <p className="commentEditorNote" role="note">Saving may tidy some of this comment’s formatting, such as line breaks or list markers.</p>}
    <EditorContent editor={editor} className="min-w-0"/>
  </div>;
}
