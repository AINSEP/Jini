import { useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type ComponentProps, type ComponentType, type Ref } from 'react';
import { closeHistory } from '@tiptap/pm/history';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { generateJSON, Mark } from '@tiptap/core';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import StarterKit from '@tiptap/starter-kit';
import { FloatingMenu } from '@tiptap/react/menus';
import type { TableOfContentData } from '@tiptap/extension-table-of-contents';
import { ChromeMenu } from '../../chrome/menu.js';
import { IconButton, MenuRow, ToolRow } from '../../chrome/rows.js';
import { imageSizeVars, imageTooLarge, maxDocumentImageBytes } from '../asset-ref.js';
import { embeddedImage, libraryImage, type EditorImageSource } from './images.js';
import { safeLink, type EditorIcon } from './toolbar.js';
import { SimpleMenus, toolbarItems, type ImageTools } from './simple-controls.js';
import { addons, type AddonSettings, type MentionNames } from './addons.js';
import { documentMenus, type DocsChrome } from './menus.js';
import { Outline, Rulers } from './page.js';
import { EditorCopy, english } from './copy.js';
import type { EditorTranslate } from './presentation-types.js';

import { Columns, Comment, Contents, defaultPage, Footnote, Highlight, PageBreak, PageProperties, PageRegion, ParagraphOptions, Subscript, Superscript } from './word-extensions.js';
import { PageSetupMenu, PaintFormat, usePaintFormat, ViewMenu, type ViewToggle } from './word-tools.js';
import { FindFields } from './find-replace.js';
import { ToolMenu } from './tool-primitives.js';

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

type EditorProps = Pick<Props, 'html' | 'label' | 'imageSource' | 'allowLocalLink' | 'onChange' | 'onSelection'>
  & { revision: { current: number }; settings?: { current: AddonSettings } };

const noSettings: { current: AddonSettings } = { current: { typography: true, translate: (key) => key, insertImages: () => {}, outline: () => {} } };

function useWordEditor({ html, label, imageSource, allowLocalLink, onChange, onSelection, revision, settings = noSettings }: EditorProps) {
  const source = useRef(imageSource);
  source.current = imageSource;
  // Node ids and heading anchors change the document without changing what is saved.
  const reported = useRef<string>(undefined);
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ codeBlock: false, link: { openOnClick: false, isAllowedUri: (href) => safeLink({ href }) || allowLocalLink?.(href) === true } }),
      Typeface, ParagraphOptions, Subscript, Superscript, Highlight, PageBreak, Columns, PageProperties, PageRegion, Footnote, Contents, Comment, TaskList, TaskItem.configure({ nested: true }),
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
    onCreate: ({ editor: live }) => { reported.current = live.getHTML(); },
    onTransaction: ({ transaction }) => { if (transaction.docChanged) revision.current += 1; },
    onUpdate: ({ editor: live }) => {
      const next = live.getHTML();
      if (next === reported.current) return;
      reported.current = next;
      onChange(next);
    },
    onSelectionUpdate: ({ editor: live }) => {
      if (live.view.hasFocus()) onSelection(selectedText(live));
    },
  });
  useEffect(() => {
    if (!editor || editor.getHTML() === html) return;
    editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false).setMeta('preventUpdate', true)
      .replaceWith(0, editor.state.doc.content.size, editor.schema.nodeFromJSON(editorJSON(editor, html)).content));
    reported.current = editor.getHTML();
  }, [editor, html]);
  return editor;
}

const PlusMenu = FloatingMenu as unknown as ComponentType<Omit<ComponentProps<typeof FloatingMenu>, 'editor'> & { editor: Editor }>;

function emptyTopLine(editor: Editor) {
  const { empty, $from } = editor.state.selection;
  return empty && $from.depth === 1 && $from.parent.type.name === 'paragraph' && !$from.parent.childCount;
}

function toolbarImageProps(source: Props['imageSource']) {
  return { images: source?.images ?? [], fetchImage: source?.fetch, readLink: source?.readLink?.bind(source) };
}

export function WordProcessor({
  html, label, readOnly, imageSource, Glyph, handle, allowLocalLink, onChange, onSelection, chrome = noChrome, mentions, twitchParent,
  translate: hostTranslate = english, maxImageBytes = maxDocumentImageBytes, useWordEditorHook = useWordEditor,
  useDocumentHandleHook = useDocumentHandle, useEditorStateHook = useEditorState,
}: Props) {
  // A host's function may take only the key, so the names it leaves in its result are filled here.
  const translate = useMemo<EditorTranslate>(() => (key, vars) => english(hostTranslate(key, vars), vars), [hostTranslate]);
  const [paged, setPaged] = useState(true);
  const [zoom, setZoom] = useState(100);
  const [spellcheck, setSpellcheck] = useState(true);
  const [typography, setTypography] = useState(true);
  const [focusBlock, setFocusBlock] = useState(false);
  const [invisible, setInvisible] = useState(false);
  const [viewing, setViewing] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [outline, setOutline] = useState<TableOfContentData>([]);
  const [page, setPage] = useState<HTMLElement | null>(null);
  const upload = useRef<HTMLInputElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const [dropIssue, setDropIssue] = useState('');
  const live = useRef<Editor | null>(null);
  const settings = useRef<AddonSettings>(noSettings.current);
  settings.current = {
    typography, mentions, translate, outline: setOutline,
    twitchParent: twitchParent ?? globalThis.location?.hostname,
    insertImages: (files, position) => {
      void Promise.all(files.map(async (file) => ({ src: await embeddedImage(file, maxImageBytes), alt: file.name }))).then((images) => {
        if (live.current?.isEditable) live.current.chain().focus().insertContentAt(position, images.map((attrs) => ({ type: 'image', attrs }))).run();
        setDropIssue('');
      }, (error: unknown) => setDropIssue(error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.message : 'Could not read the image.'));
    },
  };
  // The bridge is scoped to the mounted editor and also compares the stored revision.
  const revision = useRef(1);
  const editor = useWordEditorHook({ html, label, imageSource, allowLocalLink, onChange, onSelection, revision, settings });
  live.current = editor;
  useDocumentHandleHook(handle, editor, revision);
  const locked = Boolean(readOnly) || viewing;
  useEffect(() => { editor?.setEditable(!locked, false); }, [editor, locked]);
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
  useEffect(() => { if (editor) setPage(editor.view.dom); }, [editor]);
  useEffect(() => { if (editor) editor.commands.showInvisibleCharacters?.(invisible); }, [editor, invisible]);
  const setup = useEditorStateHook({ editor, selector: ({ editor: current }) => {
    const node = current?.state.doc.firstChild;
    return node?.type.name === 'pageProperties' ? node.attrs : defaultPage;
  } }) ?? defaultPage;
  // The menus and toolbar show these, so the editor is drawn again only when one of them changes.
  const state = useEditorStateHook({ editor, selector: ({ editor: current }) => ({
    undo: Boolean(current?.can().undo()), redo: Boolean(current?.can().redo()),
    empty: current?.state.selection.empty ?? true, columns: Boolean(current?.isActive('columns')),
  }) }) ?? { undo: false, redo: false, empty: true, columns: false };
  const paint = usePaintFormat(editor);
  const image: ImageTools = { ...toolbarImageProps(imageSource), upload: () => upload.current?.click(), maxImageBytes };
  const toggles: ViewToggle[] = [
    { label: 'Spellcheck', checked: spellcheck, change: setSpellcheck },
    { label: 'Smart quotes and dashes', checked: typography, change: setTypography },
    { label: 'Focus current block', checked: focusBlock, change: setFocusBlock },
    { label: 'Invisible characters', checked: invisible, change: setInvisible },
    { label: 'Viewing mode', checked: viewing, change: setViewing },
  ];
  const editing = Boolean(editor) && !locked;
  const menus = editor ? documentMenus({ editor, t: translate, chrome, editing, image, anchor, paint, toggles, mentions,
    twitchParent: settings.current.twitchParent, history: state, pickImport: () => importInput.current?.click() }) : [];
  const action = (key: string, icon: string, run: (() => void) | undefined, pressed?: boolean) => run
    && <IconButton label={translate(key)} pressed={pressed} onClick={run}><Glyph name={icon} /></IconButton>;
  return <EditorCopy.Provider value={translate}><div ref={anchor} className="jini-office-docs jini-office-docs-editor jini-office-docs-word-processor" data-paged={paged}
    data-paper={setup.size} data-orientation={setup.orientation} data-margin={setup.margin} data-focus={focusBlock} data-viewing={locked}
    style={{ '--jini-office-docs-page-break-label': JSON.stringify(translate('Page break')) } as React.CSSProperties}>
    <MenuRow label={translate('Document menu')} backLabel={translate('Back')} menus={menus} status={chrome.status}>
      {action('Undo saved edit', 'arrow-go-back-line', chrome.undoSaved)}
      {chrome.suggestion && action('Suggestion mode', 'quill-pen-line', chrome.suggestion.toggle, chrome.suggestion.pressed)}
      {action('Save document', 'save-line', chrome.save)}
      {action('File details', 'information-line', chrome.details)}
      {!readOnly && action('Viewing mode', 'eye-line', () => setViewing(!viewing), viewing)}
      {chrome.slot}
    </MenuRow>
    {editor && editing && <>
      <ToolRow label={translate('Formatting')} moreLabel={translate('More tools')} moreIcon={<Glyph name="more-2-line" />}
        items={toolbarItems({ editor, Glyph, image, anchor, history: state, t: translate, paint: <PaintFormat Glyph={Glyph} paint={paint} />, extras: [
          { key: 'find', node: <ToolMenu label="Find and replace" icon={<Glyph name="search-line" />}><FindFields editor={editor} /></ToolMenu> },
          { key: 'setup', node: <PageSetupMenu editor={editor} Glyph={Glyph} /> },
          { key: 'view', node: <ViewMenu Glyph={Glyph} zoom={zoom} setZoom={setZoom} toggles={toggles} /> },
        ] })} />
      <SimpleMenus editor={editor} />
      <PlusMenu editor={editor} pluginKey="jiniOfficePlus" options={{ placement: 'left', offset: 8 }}
        shouldShow={({ editor: current }) => current.isEditable && current.view.hasFocus() && emptyTopLine(current as Editor)}>
        <ChromeMenu label={translate('Insert block')} trigger="+" backLabel={translate('Back')} items={menus[2]?.items ?? []} />
      </PlusMenu>
    </>}
    {editor && editing && <ImageUpload editor={editor} input={upload} t={translate} maxBytes={maxImageBytes} />}
    {dropIssue && <span role="alert">{translate(dropIssue, imageSizeVars(maxImageBytes))}</span>}
    {chrome.importFile && <input hidden ref={importInput} type="file" accept=".doc,.docx,.md,.txt" aria-label={translate('Choose a Word, Markdown or text file')}
      onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) chrome.importFile?.(file); }} />}
    <div className="jini-office-docs-word-body">
      {outlineOpen && editor && <Outline editor={editor} items={outline} />}
      <div className="jini-office-docs-word-canvas">
        <span className="jini-office-docs-outline-toggle"><IconButton label={translate('Document outline')} pressed={outlineOpen}
          onClick={() => setOutlineOpen(!outlineOpen)}><Glyph name="list-unordered" /></IconButton></span>
        <div className="jini-office-docs-word-sheet">
          {paged && <Rulers page={page} zoom={zoom} setup={`${setup.size}:${setup.orientation}:${setup.margin}`} />}
          <div className="jini-office-docs-word-zoom" style={{ "--jini-office-docs-zoom": zoom / 100 } as React.CSSProperties}><EditorContent className="jini-office-docs-editable" editor={editor} /></div>
        </div>
      </div>
    </div>
    <footer className="jini-office-docs-word-status">
      {editor && <WordCount editor={editor} />}
      <button className="jini-office-docs-simple-tool" type="button" aria-label={translate('Page view')} title={translate('Page view')} aria-pressed={paged} onClick={() => setPaged(!paged)}>
        <Glyph name="file-list-2-line" />
      </button>
    </footer>
  </div></EditorCopy.Provider>;
}

const noChrome: DocsChrome = {};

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
