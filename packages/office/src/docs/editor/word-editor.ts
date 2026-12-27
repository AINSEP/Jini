import { useEffect, useImperativeHandle, useRef, type ComponentProps, type ComponentType, type Ref } from 'react';
import { closeHistory } from '@tiptap/pm/history';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { generateJSON, Mark } from '@tiptap/core';
import { useEditor, type Editor } from '@tiptap/react';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import StarterKit from '@tiptap/starter-kit';
import { FloatingMenu } from '@tiptap/react/menus';
import { libraryImage, type EditorImageSource } from './images.js';
import { safeLink, type EditorIcon } from './toolbar.js';
import { addons, type AddonSettings, type MentionNames } from './addons.js';
import { EndCaret, documentContent, documentHTML } from './end-caret.js';
import type { DocsChrome } from './menus.js';
import type { EditorTranslate } from './presentation-types.js';
import { Columns, Comment, Contents, Footnote, Highlight, PageBreak, PageProperties, PageRegion, ParagraphOptions, Subscript, Superscript } from './word-extensions.js';

const Typeface = Mark.create({
  name: 'typeface',
  addAttributes: () => ({
    font: { default: null, parseHTML: (element) => element.style.fontFamily.replace(/['"]/gu, '') || null,
      renderHTML: ({ font }) => font ? { style: `font-family: ${font}` } : {} },
    size: { default: null, parseHTML: (element) => element.style.fontSize || null,
      renderHTML: ({ size }) => size ? { style: `font-size: ${size}` } : {} },
    color: { default: null, parseHTML: (element) => element.style.color || null,
      renderHTML: ({ color }) => color ? { style: `color: ${color}` } : {} },
  }),
  // A tag rule, not style rules: TipTap reads the attributes above only for tag rules.
  parseHTML: () => [{ tag: 'span[style]', consuming: false,
    getAttrs: ({ style }) => style.fontFamily || style.fontSize || style.color ? null : false }],
  renderHTML: ({ HTMLAttributes }) => ['span', HTMLAttributes, 0],
});

export type WordProcessorHandle = {
  read: () => { html: string; revision: number; selection: Selection | null };
  update: (revision: number, html: string) => boolean;
};

export type Selection = { from: number; to: number; text: string };
export type Props = {
  html: string; readOnly?: boolean; label: string; imageSource?: EditorImageSource | undefined; Glyph: EditorIcon;
  handle?: Ref<WordProcessorHandle | null>;
  /** The largest image a person can add from a file or a link. */
  maxImageBytes?: number | undefined;
  translate?: EditorTranslate;
  allowLocalLink?: ((href: string) => boolean) | undefined;
  onChange: (html: string) => void; onSelection: (selection: Selection | null) => void;
  /** The menu row's host actions and save status. */
  chrome?: DocsChrome | undefined;
  /** Names offered after "@". Without them, mentions are not offered. */
  mentions?: MentionNames | undefined;
  /** The domain Twitch is told it plays on. The default is the page's own. */
  twitchParent?: string | undefined;
};

function selectedText(editor: Editor) {
  const { from, to, empty } = editor.state.selection;
  return empty ? null : { from, to, text: editor.state.doc.textBetween(from, to, '\n') };
}

export function browserSelection(editor: Editor) {
  const { view } = editor;
  const selection = view.dom.ownerDocument.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
  if (!range || !view.dom.contains(range.commonAncestorContainer)) return;
  if (range.collapsed) return null;
  return {
    from: view.posAtDOM(range.startContainer, range.startOffset),
    to: view.posAtDOM(range.endContainer, range.endOffset),
    text: selection!.toString(),
  };
}

export type EditorProps = Pick<Props, 'html' | 'label' | 'imageSource' | 'allowLocalLink' | 'onChange' | 'onSelection'>
  & { revision: { current: number }; settings?: { current: AddonSettings } };

export const noSettings: { current: AddonSettings } = { current: { typography: true, translate: (key) => key, insertImages: () => {}, outline: () => {} } };

export function useWordEditor({ html, label, imageSource, allowLocalLink, onChange, onSelection, revision, settings = noSettings }: EditorProps) {
  const source = useRef(imageSource);
  source.current = imageSource;
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ codeBlock: false, trailingNode: false, link: { openOnClick: false, isAllowedUri: (href) => safeLink({ href }) || allowLocalLink?.(href) === true } }),
      EndCaret, Typeface, ParagraphOptions, Subscript, Superscript, Highlight, PageBreak, Columns, PageProperties, PageRegion, Footnote, Contents, Comment, TaskList, TaskItem.configure({ nested: true }),
      libraryImage({ resolve: async (input) => source.current?.resolve(input), embedded: true }),
      ...addons(settings),
    ],
    content: html, injectCSS: false, immediatelyRender: false,
    editorProps: {
      attributes: { class: 'jini-office-docs-surface', role: 'textbox', 'aria-label': label, 'aria-multiline': 'true' },
      handleKeyDown: (view, event) => {
        if (!event.altKey || event.key !== 'F10') return false;
        view.dom.closest('.jini-office-docs-word-processor')?.querySelector<HTMLElement>('.jini-office-chrome-toolbar button:not(:disabled)')?.focus();
        return true;
      },
    },
    onTransaction: ({ transaction }) => { if (transaction.docChanged) revision.current += 1; },
    onUpdate: ({ editor: live, transaction }) => {
      // Focus and selection can initialize the caret.
      // Node ids and heading anchors change the document without changing what is saved.
      if (!transaction.docChanged) return;
      const next = documentHTML(live.state.doc);
      if (next !== documentHTML(transaction.before)) onChange(next);
    },
    onSelectionUpdate: ({ editor: live }) => {
      if (live.view.hasFocus()) onSelection(selectedText(live));
    },
  });
  useEffect(() => {
    if (!editor || documentHTML(editor.state.doc) === html) return;
    editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false).setMeta('preventUpdate', true)
      .replaceWith(0, editor.state.doc.content.size, editor.schema.nodeFromJSON(editorJSON(editor, html)).content));
  }, [editor, html]);
  return editor;
}

export const PlusMenu = FloatingMenu as unknown as ComponentType<Omit<ComponentProps<typeof FloatingMenu>, 'editor'> & { editor: Editor }>;

export function emptyTopLine(editor: Editor) {
  const { empty, $from } = editor.state.selection;
  return empty && $from.depth === 1 && $from.parent.type.name === 'paragraph' && !$from.parent.childCount;
}

function toolbarImageProps(source: Props['imageSource']) {
  return { images: source?.images ?? [], fetchImage: source?.fetch, readLink: source?.readLink?.bind(source) };
}

function editorJSON(editor: Editor, html: string) {
  return generateJSON(html, editor.options.extensions);
}

export function useDocumentHandle(handle: Props['handle'], editor: Editor | null, revision: { current: number }) {
  useImperativeHandle<WordProcessorHandle | null, WordProcessorHandle | null>(handle, () => !editor ? null : ({
    read: () => ({ html: documentHTML(editor.state.doc), revision: revision.current, selection: selectedText(editor) }),
    update: (expected, html) => {
      if (!editor?.isEditable || editor.isDestroyed || revision.current !== expected) return false;
      const { tr } = editor.state;
      const doc = tr.doc.copy(documentContent(tr.doc));
      const next = editor.schema.nodeFromJSON(editorJSON(editor, html));
      if (doc.eq(next)) return true;
      const { start, tail } = unchangedDocumentBlocks(doc, next);
      const replacement = next.content.cut(start, next.content.size - tail);
      editor.view.dispatch(closeHistory(tr.replaceWith(start, doc.content.size - tail, replacement)));
      editor.view.dispatch(closeHistory(editor.state.tr));
      return true;
    },
  }), [editor, revision]);
}

/** Keep unchanged blocks outside the transaction so their earlier edits stay in the undo history. */
function unchangedDocumentBlocks(before: ProseMirrorNode, after: ProseMirrorNode) {
  const smaller = Math.min(before.childCount, after.childCount);
  let first = 0;
  let last = 1;
  let start = 0;
  let tail = 0;
  while (first < smaller && before.child(first).eq(after.child(first))) {
    start += before.child(first++).nodeSize;
  }
  while (last <= smaller - first && before.child(before.childCount - last).eq(after.child(after.childCount - last))) {
    tail += before.child(before.childCount - last++).nodeSize;
  }
  return { start, tail };
}
