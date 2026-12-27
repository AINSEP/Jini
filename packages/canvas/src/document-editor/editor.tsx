import { useEffect, useRef, useState } from 'react';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { TableKit } from '@tiptap/extension-table';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Markdown } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import { EditorTranslation, assetImage, type EditorImageSource } from './images.js';
import { english, FormatButton, FormattingToolbar, safeLink, type EditorIcon } from './toolbar.js';
import { EndCaret, documentContent } from './end-caret.js';
import type { EditorTranslate } from './presentation-types.js';

export type RichTextEditorProps = {
  initialMarkdown: string;
  onChange(input: { markdown: string }): void;
  label?: string | undefined;
  imageSource?: EditorImageSource | undefined;
  translate?: EditorTranslate | undefined;
  icon?: EditorIcon | undefined;
  useEditorHook?: typeof useEditor | undefined;
};

function savedMarkdown(editor: Editor, doc: ProseMirrorNode) {
  // Serialize the same document in the source view and in change notifications.
  return editor.markdown!.serialize(doc.copy(documentContent(doc)).toJSON());
}

export function RichTextEditor({ initialMarkdown, onChange, label = 'Document content', imageSource, translate: t = english, icon: Icon, useEditorHook = useEditor }: RichTextEditorProps) {
  const [markdownMode, setMarkdownMode] = useState(false);
  const [markdown, setMarkdown] = useState(initialMarkdown);
  const source = useRef(imageSource);
  source.current = imageSource;
  const editor = useEditorHook({
    extensions: [
      StarterKit.configure({ trailingNode: false, link: { openOnClick: false, isAllowedUri: (href) => safeLink({ href }) } }),
      EndCaret, Markdown.configure({ markedOptions: { gfm: true } }),
      TableKit, TaskList, TaskItem.configure({ nested: true }),
      assetImage({ resolve: async (input) => source.current?.resolve(input) }),
    ],
    content: initialMarkdown, contentType: 'markdown',
    immediatelyRender: false,
    editorProps: { attributes: { role: 'textbox', 'aria-label': label, 'aria-multiline': 'true' } },
    onUpdate: ({ editor: live, transaction }) => {
      // A transaction that moves the caret has no Markdown edit to report.
      if (!transaction.docChanged) return;
      const next = savedMarkdown(live, live.state.doc);
      if (next !== savedMarkdown(live, transaction.before)) onChange({ markdown: next });
    },
  });
  useEffect(() => {
    if (editor) editor.setOptions({ editorProps: {
      ...editor.options.editorProps,
      attributes: { role: 'textbox', 'aria-label': label, 'aria-multiline': 'true' },
    } });
  }, [editor, label]);
  const toggle = () => {
    if (!editor) return;
    if (markdownMode) editor.commands.setContent(markdown, { contentType: 'markdown', emitUpdate: false });
    else setMarkdown(savedMarkdown(editor, editor.state.doc));
    setMarkdownMode(!markdownMode);
  };
  return <div className="document-editor">
    <div className="document-editor-toolbar" role="group" aria-label={t('Formatting')}>
      {editor && !markdownMode && <FormattingToolbar editor={editor} images={imageSource?.images ?? []} t={t} Icon={Icon} />}
      <div className="document-editor-group">
        <FormatButton label={t('Markdown source')} glyph="markdown-line" Icon={Icon} disabled={!editor}
          aria-pressed={markdownMode} onClick={toggle} />
      </div>
    </div>
    <div hidden={markdownMode}>
      <EditorTranslation.Provider value={t}><EditorContent editor={editor} /></EditorTranslation.Provider>
    </div>
    {markdownMode && <textarea className="document-editor-markdown" aria-label={t('{label} (Markdown)', { label })} value={markdown}
      onChange={(event) => { setMarkdown(event.target.value); onChange({ markdown: event.target.value }); }} />}
  </div>;
}
