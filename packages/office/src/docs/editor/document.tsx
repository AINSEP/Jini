import { useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { closeHistory } from '@tiptap/pm/history';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { generateJSON, Mark } from '@tiptap/core';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import { TableKit } from '@tiptap/extension-table';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import StarterKit from '@tiptap/starter-kit';
import { imageSizeVars, imageTooLarge, maxDocumentImageBytes } from '../asset-ref.js';
import { embeddedImage, libraryImage, type EditorImageSource } from './images.js';
import { safeLink, type EditorIcon } from './toolbar.js';
import { SimpleMenus, SimpleToolbar } from './simple-controls.js';
import { EditorCopy, english } from './copy.js';
import type { EditorTranslate } from './presentation-types.js';
import { ToolMenu } from './tool-primitives.js';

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
type Props = {
  html: string; readOnly?: boolean; label: string; imageSource?: EditorImageSource | undefined; Glyph: EditorIcon;
  handle?: Ref<WordProcessorHandle | null>;
  /** The largest image a person can add from a file or a link. */
  maxImageBytes?: number | undefined;
  translate?: EditorTranslate;
  useWordEditorHook?: typeof useWordEditor;
  useDocumentHandleHook?: typeof useDocumentHandle;
  useEditorStateHook?: typeof useEditorState;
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
  const [status, report] = useState<{ key: string; vars?: Record<string, number> }>();
  const t = useContext(EditorCopy);
  const next = (edit: boolean) => {
    const matches: number[] = [];
    if (query) editor.state.doc.descendants((node, pos) => {
      if (!node.isTextblock) return true;
      const text = node.textBetween(0, node.content.size, '', '\uFFFC');
      for (let i = text.indexOf(query); i >= 0; i = text.indexOf(query, i + query.length)) matches.push(pos + i + 1);
      return false;
    });
    if (!matches.length) return report({ key: query ? 'No matches.' : 'Enter text to find.' });
    const selection = editor.state.selection;
    const matchingSelection = matches.includes(selection.from) && selection.to === selection.from + query.length;
    const from = edit && matchingSelection ? selection.from : (matches.find((position) => position >= selection.to) ?? matches[0]!);
    if (edit) editor.view.dispatch(editor.state.tr.insertText(replacement, from, from + query.length));
    else editor.chain().focus().setTextSelection({ from, to: from + query.length }).run();
    report(edit ? { key: 'Replaced match.' } : { key: 'Match {index} of {total}.', vars: { index: matches.indexOf(from) + 1, total: matches.length } });
  };
  return <ToolMenu label="Find and replace" icon={<Glyph name="search-line" />}>
    <div className="jini-office-docs-simple-fields" role="group" aria-label={t('Find and replace')}>
      <label>{t('Find')} <input value={query} onChange={(event) => find(event.target.value)} /></label>
      <label>{t('Replace with')} <input value={replacement} onChange={(event) => replace(event.target.value)} /></label>
      <div><button type="button" onClick={() => next(false)}>{t('Find next')}</button>
        <button type="button" onClick={() => next(true)}>{t('Replace')}</button></div>
      {status && <span role="status">{t(status.key, status.vars)}</span>}
    </div>
  </ToolMenu>;
}

function ImageUpload({ editor, input, t, maxBytes }: { editor: Editor; t: EditorTranslate; maxBytes: number; input: React.RefObject<HTMLInputElement | null> }) {
  const [issue, showIssue] = useState('');
  const insert = async (image?: File) => {
    if (!image) return;
    if (image.size > maxBytes) return showIssue(imageTooLarge);
    const field = input.current;
    const isCurrent = () => field !== null && input.current === field && !editor.isDestroyed;
    try {
      const src = await embeddedImage(image, maxBytes);
      if (!isCurrent()) return;
      editor.chain().focus().setImage({ src, alt: image.name }).run();
      showIssue('');
    } catch (error) {
      // Only our typed errors carry a message meant for people; platform errors have numeric codes or none.
      const typed = error instanceof Error && 'code' in error && typeof error.code === 'string';
      if (isCurrent()) showIssue(typed ? error.message : 'Could not read the image.');
    }
  };
  return <>
    <input hidden ref={input} type="file" accept="image/png,image/jpeg,image/gif,image/webp" aria-label={t('Choose image')}
      onChange={(event) => { void insert(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
    {issue && <span role="alert">{t(issue, imageSizeVars(maxBytes))}</span>}
  </>;
}

function WordCount({ editor, useEditorStateHook = useEditorState }: { editor: Editor; useEditorStateHook?: typeof useEditorState }) {
  const text = useEditorStateHook({ editor, selector: ({ editor: current }) => current.getText().trim() });
  const words = text.match(/\S+/gu)?.length ?? 0;
  const characters = [...text].length;
  const t = useContext(EditorCopy);
  return <span>{t(words === 1 ? '{count} word' : '{count} words', { count: words })} · {t(characters === 1 ? '{count} character' : '{count} characters', { count: characters })}</span>;
}

function useWordEditor({ html, label, imageSource, allowLocalLink, onChange, onSelection, revision }:
  Pick<Props, 'html' | 'label' | 'imageSource' | 'allowLocalLink' | 'onChange' | 'onSelection'> & { revision: { current: number } }) {
  const source = useRef(imageSource);
  source.current = imageSource;
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, isAllowedUri: (href) => safeLink({ href }) || allowLocalLink?.(href) === true } }),
      Typeface, ParagraphOptions, Subscript, Superscript, Highlight, PageBreak, Columns, PageProperties, PageRegion, Footnote, Contents, Comment, TableKit, TaskList, TaskItem.configure({ nested: true }),
      libraryImage({ resolve: async (input) => source.current?.resolve(input), embedded: true }),
    ],
    content: html, injectCSS: false, immediatelyRender: false,
    editorProps: {
      attributes: { class: 'jini-office-docs-surface', role: 'textbox', 'aria-label': label, 'aria-multiline': 'true' },
      handleKeyDown: (view, event) => {
        if (!event.altKey || event.key !== 'F10') return false;
        view.dom.closest('.jini-office-docs-word-processor')?.querySelector<HTMLElement>('.tiptap-toolbar button:not(:disabled)')?.focus();
        return true;
      },
    },
    onTransaction: ({ transaction }) => { if (transaction.docChanged) revision.current += 1; },
    onUpdate: ({ editor: live }) => onChange(live.getHTML()),
    onSelectionUpdate: ({ editor: live }) => {
      if (live.view.hasFocus()) onSelection(selectedText(live));
    },
  });
  useEffect(() => {
    if (!editor || editor.getHTML() === html) return;
    editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false).setMeta('preventUpdate', true)
      .replaceWith(0, editor.state.doc.content.size, editor.schema.nodeFromJSON(editorJSON(editor, html)).content));
  }, [editor, html]);
  return editor;
}

function toolbarImageProps(source: Props['imageSource']) {
  return { images: source?.images ?? [], fetchImage: source?.fetch, readLink: source?.readLink?.bind(source) };
}

export function WordProcessor({
  html, label, readOnly, imageSource, Glyph, handle, allowLocalLink, onChange, onSelection,
  translate: hostTranslate = english, maxImageBytes = maxDocumentImageBytes, useWordEditorHook = useWordEditor,
  useDocumentHandleHook = useDocumentHandle, useEditorStateHook = useEditorState,
}: Props) {
  // A host's function may take only the key, so the names it leaves in its result are filled here.
  const translate = useMemo<EditorTranslate>(() => (key, vars) => english(hostTranslate(key, vars), vars), [hostTranslate]);
  const [paged, setPaged] = useState(true);
  const [zoom, setZoom] = useState(100);
  const [spellcheck, setSpellcheck] = useState(true);
  const upload = useRef<HTMLInputElement>(null);
  // The bridge is scoped to the mounted editor and also compares the stored revision.
  const revision = useRef(1);
  const editor = useWordEditorHook({ html, label, imageSource, allowLocalLink, onChange, onSelection, revision });
  useDocumentHandleHook(handle, editor, revision);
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
  const setup = useEditorStateHook({ editor, selector: ({ editor: current }) => {
    const node = current?.state.doc.firstChild;
    return node?.type.name === 'pageProperties' ? node.attrs : defaultPage;
  } }) ?? defaultPage;
  return <EditorCopy.Provider value={translate}><div className="jini-office-docs jini-office-docs-editor jini-office-docs-word-processor" data-paged={paged}
    data-paper={setup.size} data-orientation={setup.orientation} data-margin={setup.margin}
    style={{ '--jini-office-docs-page-break-label': JSON.stringify(translate('Page break')) } as React.CSSProperties}>
    {editor && !readOnly && <>
      <SimpleToolbar editor={editor} {...toolbarImageProps(imageSource)} upload={() => upload.current?.click()} Glyph={Glyph} maxImageBytes={maxImageBytes}
        extras={<><FindReplace editor={editor} Glyph={Glyph} />
          <PageTools editor={editor} Glyph={Glyph} zoom={zoom} setZoom={setZoom} spellcheck={spellcheck} setSpellcheck={setSpellcheck} />
        </>} />
      <SimpleMenus editor={editor} />
      <ImageUpload editor={editor} input={upload} t={translate} maxBytes={maxImageBytes} />
    </>}
    <div className="jini-office-docs-word-canvas"><div className="jini-office-docs-word-zoom" style={{ "--jini-office-docs-zoom": zoom / 100 } as React.CSSProperties}><EditorContent className="jini-office-docs-editable" editor={editor} /></div></div>
    <footer className="jini-office-docs-word-status">
      {editor && <WordCount editor={editor} />}
      <button className="jini-office-docs-simple-tool" type="button" aria-label={translate('Page view')} title={translate('Page view')} aria-pressed={paged} onClick={() => setPaged(!paged)}>
        <Glyph name="file-list-2-line" />
      </button>
    </footer>
  </div></EditorCopy.Provider>;
}

function editorJSON(editor: Editor, html: string) {
  return generateJSON(html, editor.options.extensions);
}

function useDocumentHandle(handle: Props['handle'], editor: Editor | null, revision: { current: number }) {
  useImperativeHandle<WordProcessorHandle | null, WordProcessorHandle | null>(handle, () => !editor ? null : ({
    read: () => ({ html: editor.getHTML(), revision: revision.current, selection: selectedText(editor) }),
    update: (expected, html) => {
      if (!editor?.isEditable || editor.isDestroyed || revision.current !== expected) return false;
      const { doc, tr } = editor.state;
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
