import { useContext, useState } from 'react';
import { useEditorState, type Editor } from '@tiptap/react';
import { EditorCopy } from './copy.js';
import { MenuAction, ToolButton, ToolMenu } from './tool-primitives.js';
import type { EditorIcon } from './toolbar.js';
import { defaultPage, pageMargins, pageSizes, type PageSetup } from './word-extensions.js';

export const symbols = ['—', '–', '…', '•', '©', '®', '™', '°', '±', '×', '÷', '€', '£', '¥', '→', '✓'];
export const emoji = ['😀', '🙂', '🎉', '✅', '📌', '💡', '📅', '⭐', '❤️', '👏', '🔍', '✍️'];

export function CharacterMenu({ editor, Glyph }: { editor: Editor; Glyph: EditorIcon }) {
  const t = useContext(EditorCopy);
  const insert = (value: string) => editor.chain().focus().insertContent([{ type: 'text', text: value }]).run();
  return <ToolMenu label="Characters and date" icon={<Glyph name="emotion-line" />}>
    <div className="jini-office-docs-character-menu">
      <strong>{t('Emoji')}</strong><div>{emoji.map((value) => <MenuAction key={value} name={value} run={() => insert(value)} />)}</div>
      <strong>{t('Special characters')}</strong><div>{symbols.map((value) => <MenuAction key={value} name={value} run={() => insert(value)} />)}</div>
      <MenuAction name="Insert date" run={() => insert(new Intl.DateTimeFormat(undefined, { dateStyle: 'long' }).format(new Date()))} />
    </div>
  </ToolMenu>;
}

export function insertContents(editor: Editor) {
  const headings: { level: number; text: string }[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'tableOfContents') return false;
    if (node.type.name === 'heading' && node.textContent.trim()) headings.push({ level: Number(node.attrs['level']), text: node.textContent });
    return true;
  });
  if (!headings.length) return 'Add a heading before inserting a table of contents.';
  const content = headings.map(({ level, text }) => ({ type: 'paragraph', attrs: { indent: Math.max(0, level - 1) },
    content: [{ type: 'text', text }] }));
  const existing = findBlock(editor, 'tableOfContents');
  const node = editor.schema.nodes['tableOfContents']!.create(null, content.map((line) => editor.schema.nodeFromJSON(line)));
  if (existing) editor.view.dispatch(editor.state.tr.replaceWith(existing.position, existing.position + existing.node.nodeSize, node));
  else editor.chain().focus().insertContent(node.toJSON()).run();
  return '';
}

function findBlock(editor: Editor, name: string, region?: string) {
  let result: { position: number; node: Editor['state']['doc'] } | undefined;
  editor.state.doc.forEach((node, position) => {
    if (node.type.name === name && (region === undefined || node.attrs['region'] === region)) result = { node, position };
  });
  return result;
}

export function StructureMenu({ editor, Glyph }: { editor: Editor; Glyph: EditorIcon }) {
  const t = useContext(EditorCopy);
  const [notice, report] = useState('');
  const [note, setNote] = useState('');
  const insertFootnote = () => {
    const value = note.trim();
    if (!value) return;
    editor.chain().focus().insertContent({ type: 'footnote', attrs: { text: value } }).run();
    setNote('');
  };
  return <ToolMenu label="Page elements" icon={<Glyph name="layout-column-line" />}>
    <MenuAction name="Horizontal rule" run={() => editor.chain().focus().setHorizontalRule().run()} />
    <MenuAction name="Page break" run={() => editor.chain().focus().insertContent({ type: 'pageBreak' }).run()} />
    <MenuAction name="Two columns" run={() => editor.chain().focus().wrapIn('columns', { count: 2 }).run()} />
    <MenuAction name="Three columns" run={() => editor.chain().focus().wrapIn('columns', { count: 3 }).run()} />
    <MenuAction name="Remove columns" run={() => editor.chain().focus().lift('columns').run()} />
    <button type="button" onClick={() => report(insertContents(editor))}>{t('Insert or refresh table of contents')}</button>
    <form className="jini-office-docs-simple-fields" onSubmit={(event) => { event.preventDefault(); insertFootnote(); }}>
      <label>{t('Footnote')} <input maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} /></label>
      <button type="submit">{t('Insert footnote')}</button>
    </form>
    {notice && <p role="status">{t(notice)}</p>}
  </ToolMenu>;
}

export function CommentMenu({ editor, Glyph, useEditorStateHook = useEditorState }: { editor: Editor; Glyph: EditorIcon; useEditorStateHook?: typeof useEditorState }) {
  const t = useContext(EditorCopy);
  const [comment, setComment] = useState('');
  const state = useEditorStateHook({ editor, selector: ({ editor: live }) => ({
    selected: !live.state.selection.empty, active: String(live.getAttributes('documentComment')['text'] ?? ''),
  }) });
  return <ToolMenu label="Comments" icon={<Glyph name="chat-1-line" />}>
    {state.active && <span>{state.active}</span>}
    <form className="jini-office-docs-simple-fields" onSubmit={(event) => {
      event.preventDefault();
      if (!state.selected || !comment.trim()) return;
      editor.chain().focus().setMark('documentComment', { text: comment.trim() }).run();
      setComment('');
    }}>
      <label>{t('Comment on selection')} <input maxLength={500} value={comment} onChange={(event) => setComment(event.target.value)} /></label>
      <button type="submit" disabled={!state.selected || !comment.trim()}>{t('Add comment')}</button>
    </form>
    {state.active && <MenuAction name="Resolve comment" run={() => editor.chain().focus().extendMarkRange('documentComment').unsetMark('documentComment').run()} />}
  </ToolMenu>;
}

/** A region's lines are text separated by hard breaks. The form shows one line of text for each. */
function regionText(editor: Editor, region: 'header' | 'footer'): string {
  const node = findBlock(editor, 'pageRegion', region)?.node;
  return node?.textBetween(0, node.content.size, '', leaf => leaf.type.name === 'hardBreak' ? '\n' : '') ?? '';
}

function pageRegion(editor: Editor, region: 'header' | 'footer', text: string) {
  const existing = findBlock(editor, 'pageRegion', region);
  if (text === regionText(editor, region)) return;
  const transaction = editor.state.tr;
  if (existing) transaction.delete(existing.position, existing.position + existing.node.nodeSize);
  if (text) {
    const content = text.split('\n').flatMap((line, index) => [
      ...(index ? [editor.schema.nodes['hardBreak']!.create()] : []),
      ...(line ? [editor.schema.text(line)] : []),
    ]);
    const node = editor.schema.nodes['pageRegion']!.create({ region }, content);
    const position = region === 'footer' ? transaction.doc.content.size : transaction.doc.firstChild?.type.name === 'pageProperties' ? 1 : 0;
    transaction.insert(position, node);
  }
  editor.view.dispatch(transaction);
}

function applySetup(editor: Editor, settings: PageSetup) {
  const existing = editor.state.doc.firstChild;
  const node = editor.schema.nodes['pageProperties']!.create(settings);
  const transaction = editor.state.tr.replaceWith(0, existing?.type.name === 'pageProperties' ? existing.nodeSize : 0, node);
  editor.view.dispatch(transaction);
}

export function PageFields({ editor }: { editor: Editor }) {
  const t = useContext(EditorCopy);
  const initial = editor.state.doc.firstChild;
  const config = initial?.type.name === 'pageProperties' ? initial.attrs as PageSetup : defaultPage;
  const [setup, setSetup] = useState(config);
  const [header, setHeader] = useState(() => regionText(editor, 'header'));
  const [footer, setFooter] = useState(() => regionText(editor, 'footer'));
  return <form className="jini-office-docs-simple-fields" onSubmit={(event) => {
    event.preventDefault();
    applySetup(editor, setup);
    pageRegion(editor, 'header', header);
    pageRegion(editor, 'footer', footer);
  }}>
    <label>{t('Paper size')} <select value={setup.size} onChange={(event) => setSetup({ ...setup, size: event.target.value as PageSetup['size'] })}>
      {pageSizes.map((size) => <option key={size} value={size}>{t(size === 'a4' ? 'A4' : size[0]!.toUpperCase() + size.slice(1))}</option>)}
    </select></label>
    <label>{t('Margins')} <select value={setup.margin} onChange={(event) => setSetup({ ...setup, margin: event.target.value as PageSetup['margin'] })}>
      {pageMargins.map((margin) => <option key={margin} value={margin}>{t(margin)}</option>)}
    </select></label>
    <label>{t('Orientation')} <select value={setup.orientation} onChange={(event) => setSetup({ ...setup, orientation: event.target.value as PageSetup['orientation'] })}>
      <option value="portrait">{t('Portrait')}</option><option value="landscape">{t('Landscape')}</option>
    </select></label>
    <label>{t('Header')} <textarea rows={2} value={header} maxLength={240} onChange={(event) => setHeader(event.target.value)} /></label>
    <label>{t('Footer')} <textarea rows={2} value={footer} maxLength={240} onChange={(event) => setFooter(event.target.value)} /></label>
    <button type="submit">{t('Apply page setup')}</button>
  </form>;
}

export const zoomLevels = [75, 90, 100, 110, 125, 150];

export type ViewToggle = { label: string; checked: boolean; change: (checked: boolean) => void };

export function PageSetupMenu({ editor, Glyph }: { editor: Editor; Glyph: EditorIcon }) {
  return <ToolMenu label="Page setup" icon={<Glyph name="pages-line" />}><PageFields editor={editor} /></ToolMenu>;
}

export function ViewMenu({ Glyph, zoom, setZoom, toggles }: {
  Glyph: EditorIcon; zoom: number; setZoom: (zoom: number) => void; toggles: readonly ViewToggle[];
}) {
  const t = useContext(EditorCopy);
  return <ToolMenu label="Zoom and proofing" icon={<Glyph name="zoom-in-line" />}>
    <div className="jini-office-docs-simple-fields">
      <label>{t('Zoom')} <select value={zoom} onChange={(event) => setZoom(Number(event.target.value))}>
        {zoomLevels.map((value) => <option key={value} value={value}>{value}%</option>)}
      </select></label>
      {toggles.map(({ label, checked, change }) => <label key={label}>
        <input type="checkbox" checked={checked} onChange={(event) => change(event.target.checked)} /> {t(label)}</label>)}
    </div>
  </ToolMenu>;
}

function transferMarks(editor: Editor) {
  const { $from } = editor.state.selection;
  return { marks: editor.state.storedMarks ?? $from.marks(), block: $from.parent.attrs };
}

/** Copy the formatting at the cursor, then apply it to the next selection. The menu and the toolbar share one copy. */
export function usePaintFormat(editor: Editor | null) {
  const [paint, setPaint] = useState<ReturnType<typeof transferMarks>>();
  return { active: Boolean(paint), toggle: () => {
    if (!editor) return;
    if (!paint) { setPaint(transferMarks(editor)); return; }
    const chain = editor.chain().focus().unsetAllMarks();
    for (const mark of paint.marks) chain.setMark(mark.type.name, mark.attrs);
    const { align, spacing, indent } = paint.block;
    chain.updateAttributes('paragraph', { align, spacing, indent }).updateAttributes('heading', { align, spacing, indent }).run();
    setPaint(undefined);
  } };
}

export function PaintFormat({ Glyph, paint }: { Glyph: EditorIcon; paint: ReturnType<typeof usePaintFormat> }) {
  return <ToolButton label={paint.active ? 'Apply copied formatting' : 'Format painter · copy formatting'}
    icon={<Glyph name="paint-brush-line" />} pressed={paint.active} onClick={paint.toggle} />;
}
