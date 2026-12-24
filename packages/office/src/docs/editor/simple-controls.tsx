import { useContext, useEffect, useId, useRef, useState, type ComponentProps, type ComponentType, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useEditorState, type Editor } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import {
  AlignCenterIcon, AlignJustifyIcon, AlignLeftIcon, AlignRightIcon, BoldIcon, Code2Icon, HeadingIcon,
  ImagePlusIcon, ItalicIcon, LinkIcon, ListIcon, Redo2Icon, StrikeIcon, UnderlineIcon, Undo2Icon,
} from './tiptap-ui/icons.js';
import { Toolbar, ToolbarGroup } from './tiptap-ui/toolbar.js';
import { safeLink, type EditorIcon } from './toolbar.js';
import { imageReference, type EditorImage } from './images.js';
import { imageSizeVars, imageTooLarge, maxDocumentImageBytes, wrongImageType } from '../asset-ref.js';
import { EditorCopy, english } from './copy.js';
import { MenuAction, ToolButton, ToolMenu } from './tool-primitives.js';
import { CharacterMenu, CommentMenu, PaintFormat, StructureMenu, ToolbarOverflow } from './word-tools.js';

export { MenuAction, ToolButton, ToolMenu } from './tool-primitives.js';

// The UI shell resolves another Tiptap 3 minor. This adapter supplies the editor
// constructed by this package to the official menu's structural editor API.
const EditorBubbleMenu = BubbleMenu as unknown as ComponentType<Omit<ComponentProps<typeof BubbleMenu>, 'editor'> & { editor: Editor }>;

const marks = [
  ['Bold', 'bold', <BoldIcon />], ['Italic', 'italic', <ItalicIcon />], ['Underline', 'underline', <UnderlineIcon />],
  ['Strikethrough', 'strike', <StrikeIcon />], ['Inline code', 'code', <Code2Icon />],
  ['Subscript', 'subscript', <span>x<sub>2</sub></span>], ['Superscript', 'superscript', <span>x<sup>2</sup></span>],
] as const;

function MarkButtons({ editor, from = 0, to, useEditorStateHook = useEditorState }: { editor: Editor; from?: number; to?: number | undefined; useEditorStateHook?: typeof useEditorState }) {
  const active = useEditorStateHook({ editor, selector: ({ editor }) => marks.map(([, mark]) => editor.isActive(mark)) });
  return <>{marks.slice(from, to).map(([label, mark, icon], index) =>
    <ToolButton key={mark} icon={icon} label={label} pressed={active[from + index]} onClick={() => editor.chain().focus().toggleMark(mark).run()} />)}</>;
}

const headingLevels = [1, 2, 3, 4, 5, 6] as const;
type Action = { name: string; vars?: Record<string, number>; run: () => void };
function blockActions(editor: Editor): Action[] {
  const chain = () => editor.chain().focus();
  return [
    { name: 'Normal', run: () => chain().setParagraph().updateAttributes('paragraph', { paragraphStyle: null }).run() },
    { name: 'Title', run: () => chain().setParagraph().updateAttributes('paragraph', { paragraphStyle: 'title' }).run() },
    { name: 'Subtitle', run: () => chain().setParagraph().updateAttributes('paragraph', { paragraphStyle: 'subtitle' }).run() },
    ...headingLevels.map((level) => ({ name: 'Heading {level}', vars: { level }, run: () => chain().setHeading({ level }).updateAttributes('heading', { paragraphStyle: null }).run() })),
    { name: 'Bullet list', run: () => chain().toggleBulletList().run() },
    { name: 'Numbered list', run: () => chain().toggleOrderedList().run() },
    { name: 'Checklist', run: () => chain().toggleTaskList().run() },
    { name: 'Multilevel numbered list', run: () => {
      if (editor.isActive('orderedList')) chain().sinkListItem('listItem').run();
      else chain().toggleOrderedList().run();
    } },
    { name: 'Nest list item', run: () => chain().sinkListItem(editor.isActive('taskItem') ? 'taskItem' : 'listItem').run() },
    { name: 'Unnest list item', run: () => chain().liftListItem(editor.isActive('taskItem') ? 'taskItem' : 'listItem').run() },
    { name: 'Blockquote', run: () => chain().toggleBlockquote().run() },
    { name: 'Code block', run: () => chain().toggleCodeBlock().run() },
    { name: 'Page break', run: () => chain().insertContent({ type: 'pageBreak' }).run() },
    { name: 'Horizontal rule', run: () => chain().setHorizontalRule().run() },
    { name: 'Table', run: () => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  ];
}

function LinkFields({ editor }: { editor: Editor }) {
  const t = useContext(EditorCopy);
  const [href, setHref] = useState(String(editor.getAttributes('link')['href'] ?? ''));
  const [error, report] = useState(false);
  const apply = () => {
    const value = href.trim();
    if (value && !safeLink({ href: value })) { report(true); return; }
    const chain = editor.chain().focus().extendMarkRange('link');
    if (value) chain.setLink({ href: value }).run();
    else chain.unsetLink().run();
    report(false);
  };
  return <form className="jini-office-docs-simple-fields" onSubmit={(event) => { event.preventDefault(); apply(); }}>
    <label>{t('Link URL')} <input type="text" value={href} onChange={(event) => setHref(event.target.value)} placeholder="https://example.com" /></label>
    <div><button type="submit">{t('Apply link')}</button>
      <button type="button" data-close-menu onClick={() => editor.chain().focus().extendMarkRange('link').unsetLink().run()}>{t('Remove link')}</button></div>
    {error && <small role="alert">{t('Enter an HTTP, HTTPS, or mailto URL.')}</small>}
  </form>;
}

const fonts = ['Arial', 'Calibri', 'Cambria', 'Georgia', 'Helvetica', 'Verdana', 'Courier New', 'Times New Roman'];
const aligns = [['left', AlignLeftIcon], ['center', AlignCenterIcon], ['right', AlignRightIcon], ['justify', AlignJustifyIcon]] as const;

function FontSizeButtons({ editor, Glyph, useEditorStateHook = useEditorState }: { editor: Editor; Glyph: EditorIcon; useEditorStateHook?: typeof useEditorState }) {
  const current = useEditorStateHook({ editor, selector: ({ editor: active }) => active.getAttributes('typeface')['size'] as string | null });
  const resize = (change: number) => {
    const size = Math.min(96, Math.max(8, (Number.parseInt(current ?? '12', 10) || 12) + change));
    editor.chain().focus().setMark('typeface', { size: size + 'pt' }).run();
  };
  return <>
    <ToolButton label="Decrease font size" icon={<Glyph name="font-size-2" />} onClick={() => resize(-1)} />
    <ToolButton label="Increase font size" icon={<Glyph name="font-size" />} onClick={() => resize(1)} />
  </>;
}

function Styles({ editor, Glyph, narrow, useEditorStateHook = useEditorState }: { editor: Editor; Glyph: EditorIcon; narrow: boolean; useEditorStateHook?: typeof useEditorState }) {
  const state = useEditorStateHook({ editor, selector: ({ editor: current }) => ({
    font: current.getAttributes('typeface')['font'] as string | null,
    size: current.getAttributes('typeface')['size'] as string | null,
    align: current.getAttributes('heading')['align'] ?? current.getAttributes('paragraph')['align'],
    indent: Number(current.state.selection.$from.parent.attrs['indent'] ?? 0),
    spacing: String(current.state.selection.$from.parent.attrs['spacing'] ?? '1'),
  }) });
  const t = useContext(EditorCopy);
  const update = (attributes: Record<string, string | number>) =>
    editor.chain().focus().updateAttributes('paragraph', attributes).updateAttributes('heading', attributes).run();
  return <>
    <ToolMenu label="Font and size" icon={<span className="jini-office-docs-font-icon">Aa</span>}>
      <div className="jini-office-docs-simple-fields">
        <label>{t('Font')} <select value={state.font ?? ''} onChange={(event) => editor.chain().focus().setMark('typeface', { font: event.target.value || null }).run()}>
          <option value="">{t('Default font')}</option>{[...new Set([...fonts, ...(state.font ? [state.font] : [])])].map((font) => <option key={font}>{font}</option>)}
        </select></label>
        <label>{t('Font size')} <select value={state.size ?? ''} onChange={(event) => editor.chain().focus().setMark('typeface', { size: event.target.value || null }).run()}>
          <option value="">{t('Default size')}</option>{[...new Set(['10pt', '12pt', '14pt', '18pt', '24pt', '36pt', ...(state.size ? [state.size] : [])])].map((size) => <option key={size}>{size}</option>)}
        </select></label>
      </div>
    </ToolMenu>
    {!narrow && <FontSizeButtons editor={editor} Glyph={Glyph} />}
    <ToolMenu label="Alignment" icon={<AlignLeftIcon />}>
      {aligns.map(([align, Icon]) => <button key={align} type="button" data-close-menu aria-pressed={(state.align ?? 'left') === align}
        onMouseDown={(event) => event.preventDefault()} onClick={() => editor.chain().focus().updateAttributes('paragraph', { align }).updateAttributes('heading', { align }).run()}>
        <Icon />{t(align[0]!.toUpperCase() + align.slice(1))}
      </button>)}
    </ToolMenu>
    <ToolMenu label="Line spacing and indentation" icon={<Glyph name="line-height" />}>
      {['1', '1.15', '1.5', '2'].map((spacing) => <MenuAction key={spacing} name="{spacing} line spacing" vars={{ spacing }} active={state.spacing === spacing} run={() => update({ spacing })} />)}
      <MenuAction name="Indent" run={() => update({ indent: Math.min(8, state.indent + 1) })} />
      <MenuAction name="Outdent" run={() => update({ indent: Math.max(0, state.indent - 1) })} />
    </ToolMenu>
  </>;
}

function TableMenu({ editor, Glyph, useEditorStateHook = useEditorState }: { editor: Editor; Glyph: EditorIcon; useEditorStateHook?: typeof useEditorState }) {
  const active = useEditorStateHook({ editor, selector: ({ editor }) => editor.isActive('table') });
  const chain = () => editor.chain().focus();
  return <ToolMenu label="Table" icon={<Glyph name="table-line" />}>
    <MenuAction name="Insert table" run={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} />
    {active && <>
      <MenuAction name="Add row" run={() => chain().addRowAfter().run()} />
      <MenuAction name="Add column" run={() => chain().addColumnAfter().run()} />
      <MenuAction name="Delete row" run={() => chain().deleteRow().run()} />
      <MenuAction name="Delete column" run={() => chain().deleteColumn().run()} />
      <MenuAction name="Insert row above" run={() => chain().addRowBefore().run()} />
      <MenuAction name="Insert column before" run={() => chain().addColumnBefore().run()} />
      <MenuAction name="Merge selected cells" run={() => chain().mergeCells().run()} />
      <MenuAction name="Split cell" run={() => chain().splitCell().run()} />
      <MenuAction name="Toggle header row" run={() => chain().toggleHeaderRow().run()} />
      <MenuAction name="Toggle header column" run={() => chain().toggleHeaderColumn().run()} />
      <MenuAction name="Toggle header cell" run={() => chain().toggleHeaderCell().run()} />
      <MenuAction name="Delete table" run={() => chain().deleteTable().run()} />
    </>}
  </ToolMenu>;
}

function ColorTools({ editor, Glyph }: { editor: Editor; Glyph: EditorIcon }) {
  const t = useContext(EditorCopy);
  const palette = (mark: 'typeface' | 'highlight', label: string, colors: string[]) => <div className="jini-office-docs-color-swatches">
    {colors.map((color) => <button key={color} type="button" title={color} aria-label={t(label) + ' ' + color}
      style={{ '--jini-office-docs-swatch': color } as React.CSSProperties} onMouseDown={(event) => event.preventDefault()}
      onClick={() => editor.chain().focus().setMark(mark, { color }).run()} />)}
  </div>;
  return <ToolMenu label="Text color and highlight" icon={<Glyph name="font-color" />}>
    <div className="jini-office-docs-simple-fields">
      <span>{t('Text color')}</span>{palette('typeface', 'Text color', ['#222222', '#ffffff', '#cf3f49', '#a06125', '#176e45', '#1160b8', '#6936ad'])}
      <span>{t('Highlight')}</span>{palette('highlight', 'Highlight', ['#fff09c', '#b7eacd', '#abe1fb', '#e0d1fa', '#facac6'])}
      <MenuAction name="Reset text color" run={() => editor.chain().focus().setMark('typeface', { color: null }).run()} />
      <MenuAction name="Remove highlight" run={() => editor.chain().focus().unsetMark('highlight').run()} />
    </div>
  </ToolMenu>;
}

const rasterType = /^image\/(?:png|jpeg|gif|webp)$/u;

/** Stops at the limit instead of downloading everything first. */
async function readBounded(response: Response, type: string, limit: number) {
  const reader = response.body?.getReader();
  const chunks: BlobPart[] = [];
  let size = 0;
  for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
    size += part.value.byteLength;
    if (size > limit) {
      await reader?.cancel();
      throw new Error(imageTooLarge);
    }
    chunks.push(new Uint8Array(part.value));
  }
  return new Blob(chunks, { type });
}

async function readPublicImage(source: string, fetchImage: typeof globalThis.fetch, limit: number) {
  const url = new URL(source);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Choose a public HTTPS image URL.');
  const response = await fetchImage(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(8000) });
  const type = response.headers.get('content-type')?.split(';')[0] ?? '';
  // Only raster media belongs in the serialized image node.
  if (!response.ok || !rasterType.test(type)) throw new Error(wrongImageType);
  return readBounded(response, type, limit);
}

/** The same limits hold for what a host returns. */
function insertable(blob: Blob, limit: number) {
  if (!rasterType.test(blob.type)) throw new Error(wrongImageType);
  if (blob.size > limit) throw new Error(imageTooLarge);
  return blob;
}

type ReadImage = (url: string) => Promise<Blob>;

function linkReader(readLink: ReadImage | undefined, fetchImage: typeof globalThis.fetch | undefined, limit: number): ReadImage | undefined {
  return readLink ?? (fetchImage && ((url) => readPublicImage(url, fetchImage, limit)));
}

function ImageUrl({ editor, toolbar, read, maxBytes }: { editor: Editor; toolbar: RefObject<HTMLDivElement | null>; read: ReadImage; maxBytes: number }) {
  const t = useContext(EditorCopy);
  const [url, setUrl] = useState('');
  const [status, setStatus] = useState('');
  // A URL insert may finish after the menu closes, while the toolbar still owns the editor.
  const isCurrent = () => toolbar.current !== null && !editor.isDestroyed;
  const insert = async () => {
    setStatus('Reading image…');
    try {
      const blob = insertable(await read(url), maxBytes);
      if (!isCurrent()) return;
      const reader = new FileReader();
      reader.onerror = () => { if (isCurrent()) setStatus('Could not read the image.'); };
      reader.onload = () => {
        if (!isCurrent()) return;
        editor.chain().focus().setImage({ src: String(reader.result), alt: t('Image') }).run();
        setStatus('Image inserted.');
      };
      reader.readAsDataURL(blob);
    } catch (error) {
      if (isCurrent()) setStatus(error instanceof Error ? error.message : 'Could not load the image URL.');
    }
  };
  return <form className="jini-office-docs-simple-fields" onSubmit={(event) => { event.preventDefault(); void insert(); }}>
    <label>{t('Image URL')} <input type="url" value={url} onChange={(event) => setUrl(event.target.value)} /></label>
    <button type="submit">{t('Fetch and insert image')}</button>{status && <span role="status">{t(status, imageSizeVars(maxBytes))}</span>}
  </form>;
}

function useCompactToolbar() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(Number.POSITIVE_INFINITY);
  useEffect(() => {
    const element = ref.current;
    const Resize = element?.ownerDocument.defaultView?.ResizeObserver;
    // Embedded DOM environments may omit resize observation. Keep the full toolbar available.
    if (!element || !Resize) return;
    const observer = new Resize(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // Below `narrow` the less used buttons move into "More tools", so the toolbar fits in two rows.
  return { ref, compact: width < 965, narrow: width < 560 };
}

function ClearFormatting({ editor, Glyph }: { editor: Editor; Glyph: EditorIcon }) {
  return <ToolButton label="Clear formatting" icon={<Glyph name="format-clear" />} onClick={() => editor.chain().focus().unsetAllMarks().clearNodes()
        .updateAttributes('paragraph', { align: null, spacing: null, indent: 0, paragraphStyle: null }).run()} />;
}

export function SimpleToolbar({ editor, images, upload, Glyph, extras, fetchImage, readLink, maxImageBytes = maxDocumentImageBytes, useEditorStateHook = useEditorState, useCompactToolbarHook = useCompactToolbar }: {
  editor: Editor; images: readonly EditorImage[]; upload: () => void; Glyph: EditorIcon; extras: ReactNode; fetchImage?: typeof globalThis.fetch | undefined; readLink?: ReadImage | undefined; maxImageBytes?: number;
  useEditorStateHook?: typeof useEditorState;
  useCompactToolbarHook?: typeof useCompactToolbar;
}) {
  const state = useEditorStateHook({ editor, selector: ({ editor }) => ({ undo: editor.can().undo(), redo: editor.can().redo() }) });
  const actions = blockActions(editor);
  const { ref, compact, narrow } = useCompactToolbarHook();
  const t = useContext(EditorCopy);
  const read = linkReader(readLink, fetchImage, maxImageBytes);
  const insert = <ToolbarGroup aria-label={t('Insert')}>
    <ToolMenu label="Link" icon={<LinkIcon />}><LinkFields editor={editor} /></ToolMenu>
    <ToolMenu label="Image" icon={<ImagePlusIcon />}>
      <MenuAction name="Upload image" run={upload} />
      {read && <ImageUrl editor={editor} toolbar={ref} read={read} maxBytes={maxImageBytes} />}
      {images.map((image) => <MenuAction key={image.id} name={image.label} run={() => editor.chain().focus()
        .setImage({ src: imageReference(image), alt: image.label }).run()} />)}
    </ToolMenu>
    <TableMenu editor={editor} Glyph={Glyph} />
    <CharacterMenu editor={editor} Glyph={Glyph} />
    <StructureMenu editor={editor} Glyph={Glyph} />
  </ToolbarGroup>;
  const tools = <ToolbarGroup aria-label={t('Document tools')}><CommentMenu editor={editor} Glyph={Glyph} />{extras}</ToolbarGroup>;
  const rare = narrow && <ToolbarGroup aria-label={t('More formatting')}>
    <MarkButtons editor={editor} from={3} /><FontSizeButtons editor={editor} Glyph={Glyph} /><ClearFormatting editor={editor} Glyph={Glyph} />
  </ToolbarGroup>;
  return <div ref={ref} className="jini-office-docs-word-tools"><Toolbar aria-label={t('Formatting')}>
    <ToolbarGroup aria-label={t('History')}>
      <ToolButton label="Undo" icon={<Undo2Icon />} disabled={!state.undo} onClick={() => editor.chain().focus().undo().run()} />
      <ToolButton label="Redo" icon={<Redo2Icon />} disabled={!state.redo} onClick={() => editor.chain().focus().redo().run()} />
      <PaintFormat editor={editor} Glyph={Glyph} />
      {!narrow && <ClearFormatting editor={editor} Glyph={Glyph} />}
    </ToolbarGroup>
    <ToolbarGroup aria-label={t('Paragraph')}>
      <ToolMenu label="Paragraph style" icon={<HeadingIcon />}>
        {[...actions.slice(0, 9), ...actions.filter(({ name }) => name === 'Blockquote' || name === 'Code block')]
          .map((action) => <MenuAction key={english(action.name, action.vars)} {...action} />)}
      </ToolMenu>
      <ToolMenu label="Lists and blocks" icon={<ListIcon />}>
        {actions.filter(({ name }) => /list|nest/iu.test(name)).map((action) => <MenuAction key={english(action.name, action.vars)} {...action} />)}
      </ToolMenu>
      <Styles editor={editor} Glyph={Glyph} narrow={narrow} />
    </ToolbarGroup>
    <ToolbarGroup aria-label={t('Text marks')}><MarkButtons editor={editor} to={narrow ? 3 : undefined} /><ColorTools editor={editor} Glyph={Glyph} /></ToolbarGroup>
    {compact ? <ToolbarOverflow Glyph={Glyph}>{rare}{insert}{tools}</ToolbarOverflow> : <>{insert}{tools}</>}
  </Toolbar></div>;
}

function slashMatch(editor: Editor) {
  const { empty, $from } = editor.state.selection;
  if (!empty || !$from.parent.isTextblock) return;
  const prefix = $from.parent.textBetween(0, $from.parentOffset);
  const match = /^\/([^/\n]*)$/u.exec(prefix);
  if (match) return { from: $from.start(), to: $from.pos, filter: match[1]!.trim().toLowerCase() };
}

function useSlashMenuPosition(editor: Editor, showing: boolean, from: number | undefined, key: string, dismiss: (key: string) => void) {
  const [position, setPosition] = useState<{ left: number; top: number }>();
  useEffect(() => {
    if (!showing || from === undefined) return;
    const move = () => {
      const caret = editor.view.coordsAtPos(from);
      const left = Math.max(8, Math.min(caret.left, window.innerWidth - 248));
      const height = Math.min(296, window.innerHeight - 16);
      const top = caret.bottom + height + 8 <= window.innerHeight ? caret.bottom + 8 : Math.max(8, caret.top - height - 8);
      setPosition({ left, top });
    };
    const blur = () => dismiss(key);
    move();
    window.addEventListener('scroll', move, true);
    window.addEventListener('resize', move);
    editor.on('blur', blur);
    return () => {
      window.removeEventListener('scroll', move, true);
      window.removeEventListener('resize', move);
      editor.off('blur', blur);
    };
  }, [editor, showing, from, key, dismiss]);
  return position;
}

function SlashMenu({ editor, usePosition, useEditorStateHook = useEditorState }: { editor: Editor; usePosition: typeof useSlashMenuPosition; useEditorStateHook?: typeof useEditorState }) {
  const context = useEditorStateHook({ editor, selector: ({ editor }) => slashMatch(editor) });
  const [dismissed, dismiss] = useState('');
  const t = useContext(EditorCopy);
  const [index, setIndex] = useState(0);
  const key = context ? `${context.from}:${context.to}:${context.filter}` : '';
  const from = context?.from;
  const showing = Boolean(key && dismissed !== key);
  // The typed filter matches the shown name or the English one.
  const actions = context ? blockActions(editor).filter(({ name, vars }) =>
    [english(name, vars), t(name, vars)].some((label) => label.toLowerCase().includes(context.filter))) : [];
  const run = (action: Action) => {
    if (!context) return;
    editor.chain().focus().deleteRange({ from: context.from, to: context.to }).run();
    action.run();
    dismiss(key);
  };
  useEffect(() => { setIndex(0); }, [key]);
  const position = usePosition(editor, showing, from, key, dismiss);
  useEffect(() => {
    if (!showing) return;
    const handle = (event: KeyboardEvent) => {
      if (!['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') dismiss(key);
      else if (event.key === 'Enter') { const action = actions[index]; if (action) run(action); }
      else if (actions.length) setIndex((previous) => (previous + (event.key === 'ArrowDown' ? 1 : -1) + actions.length) % actions.length);
    };
    const dom = editor.view.dom;
    dom.addEventListener('keydown', handle, true);
    return () => dom.removeEventListener('keydown', handle, true);
  }, [editor, key, showing, index, actions]);
  if (!showing || !position) return null;
  return createPortal(<div className="jini-office-docs-slash-menu" role="listbox" aria-label={t('Slash commands')} style={{ position: 'fixed', ...position }}>
    {actions.length ? actions.map((action, i) => <button type="button" key={english(action.name, action.vars)} role="option" aria-selected={index === i}
      onMouseDown={(event) => event.preventDefault()} onClick={() => run(action)}>{t(action.name, action.vars)}</button>) : <span>{t('No matching commands')}</span>}
  </div>, editor.view.dom.closest('.jini-office-docs-word-processor') ?? editor.view.dom.ownerDocument.body);
}

export function SimpleMenus({ editor }: { editor: Editor }) {
  const id = useId();
  const t = useContext(EditorCopy);
  return <>
    <EditorBubbleMenu editor={editor} pluginKey={`format-${id}`} options={{ placement: 'top', offset: 8 }}
      shouldShow={({ state }) => editor.isEditable && !state.selection.empty}>
      <Toolbar variant="floating" aria-label={t('Selection formatting')}><MarkButtons editor={editor} to={3} />
        <ToolMenu label="Selection link" icon={<LinkIcon />}><LinkFields editor={editor} /></ToolMenu></Toolbar>
    </EditorBubbleMenu>
    <SlashMenu editor={editor} usePosition={useSlashMenuPosition} />
  </>;
}
