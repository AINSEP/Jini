import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useEditorState, type Editor } from '@tiptap/react';
import type { TableOfContentData } from '@tiptap/extension-table-of-contents';
import { maxDocumentImageBytes } from '../asset-ref.js';
import { english } from './copy.js';
import type { AddonSettings } from './addons.js';
import { embeddedImage } from './images.js';
import type { ImageTools } from './simple-controls.js';
import { usePaintFormat, type ViewToggle } from './word-tools.js';
import { defaultPage } from './word-extensions.js';
import type { EditorTranslate } from './presentation-types.js';
import { browserSelection, noSettings, useDocumentHandle, useWordEditor, type Props } from './word-editor.js';

/** How this person looks at the document. None of it is saved with the document. */
function useViewOptions() {
  const [paged, setPaged] = useState(true);
  const [zoom, setZoom] = useState(100);
  const [spellcheck, setSpellcheck] = useState(true);
  const [typography, setTypography] = useState(true);
  const [focusBlock, setFocusBlock] = useState(false);
  const [invisible, setInvisible] = useState(false);
  const [viewing, setViewing] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const toggles: ViewToggle[] = [
    { label: 'Spellcheck', checked: spellcheck, change: setSpellcheck },
    { label: 'Smart quotes and dashes', checked: typography, change: setTypography },
    { label: 'Focus current block', checked: focusBlock, change: setFocusBlock },
    { label: 'Invisible characters', checked: invisible, change: setInvisible },
    { label: 'Viewing mode', checked: viewing, change: setViewing },
  ];
  return { paged, setPaged, zoom, setZoom, spellcheck, typography, focusBlock, invisible, viewing, setViewing, outlineOpen, setOutlineOpen, toggles };
}

function imageFailure(error: unknown) {
  // Only our typed errors carry a message meant for people.
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.message : 'Could not read the image.';
}

/** Put dropped or pasted pictures into the document. */
function insertFiles(input: { files: File[]; position: number; limit: number; editor: () => Editor | null; issue: (message: string) => void }) {
  const { files, position, limit, editor, issue } = input;
  void Promise.all(files.map(async (file) => ({ src: await embeddedImage(file, limit), alt: file.name }))).then((images) => {
    const current = editor();
    if (current?.isEditable) current.chain().focus().insertContentAt(position, images.map((attrs) => ({ type: 'image', attrs }))).run();
    issue('');
  }, (error: unknown) => issue(imageFailure(error)));
}

function useAddonSettings({ options, translate, props, live }: {
  options: { typography: boolean }; translate: EditorTranslate; props: Props; live: RefObject<Editor | null>;
}) {
  const [outline, setOutline] = useState<TableOfContentData>([]);
  const [dropIssue, setDropIssue] = useState('');
  const settings = useRef<AddonSettings>(noSettings.current);
  const { mentions, twitchParent = globalThis.location?.hostname, maxImageBytes = maxDocumentImageBytes } = props;
  settings.current = { typography: options.typography, mentions, translate, twitchParent, outline: setOutline,
    insertImages: (files, position) => insertFiles({ files, position, limit: maxImageBytes, editor: () => live.current, issue: setDropIssue }) };
  return { settings, outline, dropIssue, twitchParent, maxImageBytes };
}

function useSelectionSignal(editor: Editor | null, props: Props) {
  const signal = useRef(props.onSelection);
  signal.current = props.onSelection;
  const { readOnly } = props;
  useEffect(() => {
    if (!editor || readOnly) return;
    const owner = editor.view.dom.ownerDocument;
    const read = () => {
      if (!editor.view.hasFocus()) return;
      const selected = browserSelection(editor);
      if (selected !== undefined) signal.current(selected);
    };
    owner.addEventListener('selectionchange', read);
    return () => owner.removeEventListener('selectionchange', read);
  }, [editor, readOnly]);
}

/** Carry the view options into the editor, and hand back the page element for the rulers. */
function useViewEffects(editor: Editor | null, { locked, spellcheck, invisible }: { locked: boolean; spellcheck: boolean; invisible: boolean }) {
  const [page, setPage] = useState<HTMLElement | null>(null);
  useEffect(() => { editor?.setEditable(!locked, false); }, [editor, locked]);
  useEffect(() => { editor?.view.dom.setAttribute('spellcheck', String(spellcheck)); }, [editor, spellcheck]);
  useEffect(() => { if (editor) setPage(editor.view.dom); }, [editor]);
  useEffect(() => { editor?.commands.showInvisibleCharacters?.(invisible); }, [editor, invisible]);
  return page;
}

const noHistory = { undo: false, redo: false, empty: true, columns: false };

function pageSetup({ editor: current }: { editor: Editor | null }) {
  const node = current?.state.doc.firstChild;
  return node?.type.name === 'pageProperties' ? node.attrs : defaultPage;
}

// The menus and toolbar show these, so the editor is drawn again only when one of them changes.
function menuState({ editor: current }: { editor: Editor | null }) {
  if (!current) return noHistory;
  return { undo: current.can().undo(), redo: current.can().redo(), empty: current.state.selection.empty, columns: current.isActive('columns') };
}

function imageTools(source: Props['imageSource'], upload: () => void, maxImageBytes: number): ImageTools {
  return { images: source?.images ?? [], fetchImage: source?.fetch, readLink: source?.readLink?.bind(source), upload, maxImageBytes };
}

function useDocumentState(editor: Editor | null, useEditorStateHook: typeof useEditorState) {
  const setup = useEditorStateHook({ editor, selector: pageSetup }) ?? defaultPage;
  const history = useEditorStateHook({ editor, selector: menuState }) ?? noHistory;
  return { setup, history };
}

export type SessionHooks = {
  useWordEditorHook?: typeof useWordEditor | undefined;
  useDocumentHandleHook?: typeof useDocumentHandle | undefined;
  useEditorStateHook?: typeof useEditorState | undefined;
};

/** Everything the word processor keeps while it is open. */
export function useSession(props: Props, { useWordEditorHook = useWordEditor, useDocumentHandleHook = useDocumentHandle, useEditorStateHook = useEditorState }: SessionHooks) {
  const { translate: hostTranslate = english, html, label, imageSource, allowLocalLink, onChange, onSelection } = props;
  // A host's function may take only the key, so the names it leaves in its result are filled here.
  const translate = useMemo<EditorTranslate>(() => (key, vars) => english(hostTranslate(key, vars), vars), [hostTranslate]);
  const view = useViewOptions();
  const live = useRef<Editor | null>(null);
  const addon = useAddonSettings({ options: view, translate, props, live });
  // The bridge is scoped to the mounted editor and also compares the stored revision.
  const revision = useRef(1);
  const editor = useWordEditorHook({ html, label, imageSource, allowLocalLink, onChange, onSelection, revision, settings: addon.settings });
  live.current = editor;
  useDocumentHandleHook(props.handle, editor, revision);
  const locked = Boolean(props.readOnly) || view.viewing;
  useSelectionSignal(editor, props);
  const page = useViewEffects(editor, { locked, spellcheck: view.spellcheck, invisible: view.invisible });
  const { setup, history } = useDocumentState(editor, useEditorStateHook);
  const paint = usePaintFormat(editor);
  const upload = useRef<HTMLInputElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const image = imageTools(imageSource, () => upload.current?.click(), addon.maxImageBytes);
  return { ...addon, translate, view, editor, locked, editing: Boolean(editor) && !locked, page, setup, history, paint, upload, importInput, anchor, image };
}

export type Session = ReturnType<typeof useSession>;
