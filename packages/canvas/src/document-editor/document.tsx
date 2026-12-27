import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { closeHistory } from '@tiptap/pm/history';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { createDocument, Mark } from '@tiptap/core';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import { TableKit } from '@tiptap/extension-table';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import StarterKit from '@tiptap/starter-kit';
import { assetImage, type EditorImageSource } from './images.js';
import { safeLink, type EditorIcon } from './toolbar.js';
import { SimpleMenus, SimpleToolbar } from './simple-controls.js';
import { ToolMenu } from './tool-primitives.js';
import { EndCaret, documentContent, documentHTML } from './end-caret.js';

import { Columns, Comment, Contents, defaultPage, Footnote, Highlight, PageBreak, PageProperties, PageRegion, ParagraphOptions, Subscript, Superscript } from './word-extensions.js';
import { PageTools } from './word-tools.js';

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

type Selection = { from: number; to: number; text: string };
const documentHooks = { useEditor, useEditorState, useDocumentHandle };

type Props = {
  hooks?: typeof documentHooks | undefined;
  fetchImage?: typeof fetch | undefined;
  html: string; readOnly?: boolean | undefined; label: string; imageSource?: EditorImageSource | undefined; Glyph: EditorIcon;
  handle?: Ref<WordProcessorHandle | null> | undefined;
  allowLocalLink?: ((href: string) => boolean) | undefined;
  onChange: (html: string) => void; onSelection: (selection: Selection | null) => void;
};

function selectedText(editor: Editor) {
  const { from, to, empty } = editor.state.selection;
  return empty ? null : { from, to, text: editor.state.doc.textBetween(from, to, '\n') };
}

function browserSelection(editor: Editor) {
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

function FindReplace({ editor, Glyph }: { editor: Editor; Glyph: EditorIcon }) {
  const [query, find] = useState('');
  const [replacement, replace] = useState('');
  const [status, report] = useState('');
  const next = (edit: boolean) => {
    const matches: number[] = [];
    if (query) editor.state.doc.descendants((node, pos) => {
      if (!node.isTextblock) return true;
      const text = node.textBetween(0, node.content.size, '', '\uFFFC');
      for (let i = text.indexOf(query); i >= 0; i = text.indexOf(query, i + query.length)) matches.push(pos + i + 1);
      return false;
    });
    if (!matches.length) return report(query ? 'No matches.' : 'Enter text to find.');
    const selection = editor.state.selection;
    const matchingSelection = matches.includes(selection.from) && selection.to === selection.from + query.length;
    const from = edit && matchingSelection ? selection.from : (matches.find((position) => position >= selection.to) ?? matches[0]!);
    if (edit) editor.view.dispatch(editor.state.tr.insertText(replacement, from, from + query.length));
    else editor.chain().focus().setTextSelection({ from, to: from + query.length }).run();
    report(edit ? 'Replaced match.' : `Match ${matches.indexOf(from) + 1} of ${matches.length}.`);
  };
  return <ToolMenu label="Find and replace" icon={<Glyph name="search-line" />}>
    <div className="document-simple-fields" role="group" aria-label="Find and replace">
      <label>Find <input value={query} onChange={(event) => find(event.target.value)} /></label>
      <label>Replace with <input value={replacement} onChange={(event) => replace(event.target.value)} /></label>
      <div><button type="button" onClick={() => next(false)}>Find next</button>
        <button type="button" onClick={() => next(true)}>Replace</button></div>
      {status && <span role="status">{status}</span>}
    </div>
  </ToolMenu>;
}

function ImageUpload({ editor, input }: { editor: Editor; input: React.RefObject<HTMLInputElement | null> }) {
  const [issue, report] = useState('');
  const insert = (image?: File) => {
    if (!image) return;
    if (!/^image\/(?:png|jpeg|gif|webp)$/u.test(image.type) || image.size > 2_000_000) {
      report('Choose a PNG, JPEG, GIF, or WebP image up to 2 MB.');
      return;
    }
    const field = input.current;
    const isCurrent = () => field !== null && input.current === field && !editor.isDestroyed;
    const reader = new FileReader();
    reader.onload = () => {
      if (!isCurrent()) return;
      editor.chain().focus().setImage({ src: String(reader.result), alt: image.name }).run();
      report('');
    };
    reader.onerror = () => { if (isCurrent()) report('Could not read the image.'); };
    reader.readAsDataURL(image);
  };
  return <>
    <input hidden ref={input} type="file" accept="image/png,image/jpeg,image/gif,image/webp" aria-label="Choose image"
      onChange={(event) => { insert(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
    {issue && <span role="alert">{issue}</span>}
  </>;
}

function WordCount({ editor, useEditorStateHook = useEditorState }: { editor: Editor; useEditorStateHook?: typeof useEditorState }) {
  const text = useEditorStateHook({ editor, selector: ({ editor: current }) => current.getText().trim() });
  const words = text.match(/\S+/gu)?.length ?? 0;
  return <span>{words} {words === 1 ? 'word' : 'words'} · {[...text].length} characters</span>;
}

function nextRevision(): number {
  // Use an opaque safe integer so earlier handles cannot address a newly mounted editor.
  const bytes = new Uint32Array(2);
  globalThis.crypto.getRandomValues(bytes);
  return (bytes[0]! & 0x1fffff) * 0x1_0000_0000 + bytes[1]!;
}

export function WordProcessor({ html, label, readOnly, imageSource, Glyph, handle, allowLocalLink, onChange, onSelection, fetchImage = globalThis.fetch, hooks = documentHooks }: Props) {
  const source = useRef(imageSource);
  source.current = imageSource;
  const [paged, setPaged] = useState(true);
  const [zoom, setZoom] = useState(100);
  const [spellcheck, setSpellcheck] = useState(true);
  const upload = useRef<HTMLInputElement>(null);
  const revision = useRef<number | undefined>(undefined);
  const editor = hooks.useEditor({
    extensions: [
      StarterKit.configure({ trailingNode: false, link: { openOnClick: false, isAllowedUri: (href) => safeLink({ href }) || allowLocalLink?.(href) === true } }),
      EndCaret, Typeface, ParagraphOptions, Subscript, Superscript, Highlight, PageBreak, Columns, PageProperties, PageRegion, Footnote, Contents, Comment, TableKit, TaskList, TaskItem.configure({ nested: true }),
      assetImage({ resolve: async (input) => source.current?.resolve(input), embedded: true }),
    ],
    content: html, immediatelyRender: false, editable: !readOnly,
    editorProps: {
      attributes: { role: 'textbox', 'aria-label': label, 'aria-multiline': 'true' },
      handleKeyDown: (view, event) => {
        if (!event.altKey || event.key !== 'F10') return false;
        view.dom.closest('.document-word-processor')?.querySelector<HTMLElement>('.tiptap-toolbar button:not(:disabled)')?.focus();
        return true;
      },
    },
    onTransaction: ({ transaction }) => { // Only document transactions change the write precondition.
      if (transaction.docChanged) revision.current = nextRevision(); },
    onUpdate: ({ editor: live, transaction }) => {
      // Focus and selection can initialize the caret.
      if (!transaction.docChanged) return;
      const next = documentHTML(live.state.doc);
      if (next !== documentHTML(transaction.before)) onChange(next);
    },
    onSelectionUpdate: ({ editor: live }) => {
      if (live.view.hasFocus()) onSelection(selectedText(live));
    },
  });
  useEffect(() => {
    // A host echo of the current edit must not create a second transaction.
    if (!editor || documentHTML(editor.state.doc) === html) return;
    editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false).setMeta('preventUpdate', true)
      .replaceWith(0, editor.state.doc.content.size, createDocument(html, editor.schema).content));
  }, [editor, html]);
  hooks.useDocumentHandle(handle, editor, revision);
  useEffect(() => { editor?.setEditable(!readOnly, false); }, [editor, readOnly]);
  const signalSelection = useRef(onSelection);
  signalSelection.current = onSelection;
  useEffect(() => {
    if (!editor || readOnly) return;
    const owner = editor.view.dom.ownerDocument;
    const read = () => {
      if (!editor.view.hasFocus()) return;
      const selected = browserSelection(editor);
      if (selected !== undefined) signalSelection.current(selected);
    };
    owner.addEventListener('selectionchange', read);
    return () => owner.removeEventListener('selectionchange', read);
  }, [editor, readOnly]);
  useEffect(() => { editor?.view.dom.setAttribute('spellcheck', String(spellcheck)); }, [editor, spellcheck]);
  const setup = hooks.useEditorState({ editor, selector: ({ editor: current }) => {
    const node = current?.state.doc.firstChild;
    return node?.type.name === 'pageProperties' ? node.attrs : defaultPage;
  } }) ?? defaultPage;
  return <div className="document-editor document-word-processor" data-paged={paged}
    data-paper={setup.size} data-orientation={setup.orientation} data-margin={setup.margin}>
    {editor && !readOnly && <>
      <SimpleToolbar editor={editor} images={imageSource?.images ?? []} upload={() => upload.current?.click()} Glyph={Glyph} fetchImage={fetchImage}
        extras={<><FindReplace editor={editor} Glyph={Glyph} />
          <PageTools editor={editor} Glyph={Glyph} zoom={zoom} setZoom={setZoom} spellcheck={spellcheck} setSpellcheck={setSpellcheck} />
        </>} />
      <SimpleMenus editor={editor} />
      <ImageUpload editor={editor} input={upload} />
    </>}
    <div className="document-word-canvas"><div className="document-word-zoom" style={{ zoom: zoom / 100 }}><EditorContent editor={editor} /></div></div>
    <footer className="document-word-status">
      {editor && <WordCount editor={editor} />}
      <button className="document-simple-tool" type="button" aria-label="Page view" title="Page view" aria-pressed={paged} onClick={() => setPaged(!paged)}>
        <Glyph name="file-list-2-line" />
      </button>
    </footer>
  </div>;
}

function useDocumentHandle(handle: Ref<WordProcessorHandle | null> | undefined, editor: Editor | null, revision: { current: number | undefined }) {
  useImperativeHandle<WordProcessorHandle | null, WordProcessorHandle | null>(handle, () => !editor ? null : ({
    read: () => {
      revision.current ??= nextRevision();
      return { html: documentHTML(editor.state.doc), revision: revision.current, selection: selectedText(editor) };
    },
    update: (expected, html) => {
      // Refuse updates addressed to a replaced, closed, or read-only editor.
      if (!editor.isEditable || editor.isDestroyed || revision.current !== expected) return false;
      const { tr } = editor.state;
      const doc = tr.doc.copy(documentContent(tr.doc));
      const next = createDocument(html, editor.schema);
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
