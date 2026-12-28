import type { RefObject } from 'react';
import type { Editor } from '@tiptap/react';
import type { ChromeItem } from '../../core/chrome/menu.js';
import type { ChromeMenuSpec } from '../../core/chrome/rows.js';
import type { EditorTranslate } from './presentation-types.js';
import { CommentForm, FootnoteForm, MathForm, MediaForm } from './insert-forms.js';
import { FindFields } from './find-replace.js';
import { clearFormatting, ImageMenu, insertDetails, LinkFields, type ImageTools } from './simple-controls.js';
import { emoji, insertContents, PageFields, symbols, usePaintFormat, type ViewToggle } from './word-tools.js';
import type { MentionNames } from './addons.js';

export type DocExportFormat = 'docx' | 'pdf' | 'md' | 'html';

/**
 * What the host can do with the document. A control is drawn only for an action that is supplied,
 * so a host with no rename, for example, shows no Rename item.
 */
export type DocsChrome = {
  status?: string | undefined;
  undoSaved?: (() => void) | undefined;
  save?: (() => void) | undefined;
  suggestion?: { pressed: boolean; toggle: () => void } | undefined;
  details?: (() => void) | undefined;
  importFile?: ((file: File) => void) | undefined;
  exportFile?: ((format: DocExportFormat) => void) | undefined;
  printPreview?: (() => void) | undefined;
  rename?: (() => void) | undefined;
  duplicate?: (() => void) | undefined;
  trash?: (() => void) | undefined;
  /** Host buttons at the end of the menu row. */
  slot?: import('react').ReactNode;
};

type MenuInput = {
  editor: Editor; t: EditorTranslate; chrome: DocsChrome; editing: boolean; image: ImageTools; anchor: RefObject<HTMLDivElement | null>;
  paint: ReturnType<typeof usePaintFormat>; toggles: readonly ViewToggle[]; pickImport: () => void;
  mentions?: MentionNames | undefined; twitchParent?: string | undefined; history: { undo: boolean; redo: boolean };
};

const formats: readonly [DocExportFormat, string][] = [['docx', 'Export DOCX'], ['pdf', 'Export PDF'], ['md', 'Export Markdown'], ['html', 'Export HTML']];
const line = (key: string): ChromeItem => ({ key, separator: true });

function hostItem(key: string, label: string, run: (() => void) | undefined): ChromeItem[] {
  return run ? [{ key, label, run }] : [];
}

/** Drops separators that would end up first, last or doubled once unavailable items are left out. */
function tidy(items: ChromeItem[]) {
  return items.filter((item, index) => !('separator' in item)
    || (index > 0 && !('separator' in items[index - 1]!) && items.slice(index + 1).some(next => !('separator' in next))));
}

function fileItems({ editor, t, chrome, editing, pickImport }: MenuInput): ChromeItem[] {
  const setup = (key: string, label: string): ChromeItem[] => editing ? [{ key, label, panel: () => <PageFields editor={editor} /> }] : [];
  const exportFile = chrome.exportFile;
  return tidy([
    ...hostItem('import', t('Import a Word, Markdown or text file'), chrome.importFile && pickImport),
    ...(exportFile ? formats.map(([format, label]): ChromeItem => ({ key: format, label: t(label), run: () => exportFile(format) })) : []),
    line('a'),
    ...setup('setup', t('Page setup')), ...setup('regions', t('Header and footer')),
    ...hostItem('print', t('Print preview'), chrome.printPreview),
    line('b'),
    ...hostItem('rename', t('Rename'), chrome.rename),
    ...hostItem('duplicate', t('Duplicate'), chrome.duplicate),
    ...hostItem('trash', t('Move to trash'), chrome.trash),
  ]);
}

function editItems({ editor, t, editing, paint, toggles, history }: MenuInput): ChromeItem[] {
  const view: ChromeItem[] = toggles.map(({ label, checked, change }) => ({ key: label, label: t(label), checked, run: () => change(!checked) }));
  if (!editing) return view;
  return [
    { key: 'undo', label: t('Undo'), shortcut: 'Ctrl+Z', disabled: !history.undo, run: () => editor.chain().focus().undo().run() },
    { key: 'redo', label: t('Redo'), shortcut: 'Ctrl+Shift+Z', disabled: !history.redo, run: () => editor.chain().focus().redo().run() },
    line('a'),
    { key: 'paint', label: t(paint.active ? 'Apply copied formatting' : 'Copy formatting'), run: paint.toggle },
    { key: 'clear', label: t('Clear formatting'), run: () => clearFormatting(editor) },
    { key: 'find', label: t('Find and replace'), panel: () => <FindFields editor={editor} /> },
    line('b'),
    ...view,
  ];
}

function insertItems(input: MenuInput): ChromeItem[] {
  const { editor, t, image, anchor, mentions, twitchParent } = input;
  const chain = () => editor.chain().focus();
  const text = (value: string) => chain().insertContent([{ type: 'text', text: value }]).run();
  const grid = (values: readonly string[], done: () => void) => <div className="jini-office-docs-character-menu"><div>
    {values.map(value => <button key={value} type="button" className="jini-office-chrome-item" onClick={() => { text(value); done(); }}>{value}</button>)}
  </div></div>;
  const names = typeof mentions === 'function' ? mentions() : mentions ?? [];
  return [
    { key: 'image', label: t('Image'), panel: () => <ImageMenu editor={editor} anchor={anchor} {...image} /> },
    { key: 'table', label: t('Table'), run: () => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
    { key: 'link', label: t('Link'), panel: () => <LinkFields editor={editor} /> },
    { key: 'comment', label: t('Comment'), disabled: editor.state.selection.empty, panel: done => <CommentForm editor={editor} done={done} /> },
    line('a'),
    { key: 'emoji', label: t('Emoji'), panel: done => grid(emoji, done) },
    { key: 'symbols', label: t('Special characters'), panel: done => grid(symbols, done) },
    ...(names.length ? [{ key: 'mention', label: t('Mention'), panel: (done: () => void) => <>{names.map(name =>
      <button key={name} type="button" className="jini-office-chrome-item" onClick={() => {
        chain().insertContent({ type: 'mention', attrs: { id: name, label: name } }).run(); done(); }}>{name}</button>)}</> }] : []),
    { key: 'date', label: t('Date'), run: () => text(new Intl.DateTimeFormat(undefined, { dateStyle: 'long' }).format(new Date())) },
    line('b'),
    { key: 'break', label: t('Page break'), run: () => chain().insertContent({ type: 'pageBreak' }).run() },
    { key: 'rule', label: t('Horizontal rule'), run: () => chain().setHorizontalRule().run() },
    { key: 'two', label: t('Two columns'), run: () => chain().wrapIn('columns', { count: 2 }).run() },
    { key: 'three', label: t('Three columns'), run: () => chain().wrapIn('columns', { count: 3 }).run() },
    ...(editor.isActive('columns') ? [{ key: 'columns', label: t('Remove columns'), run: () => chain().lift('columns').run() }] : []),
    { key: 'toc', label: t('Table of contents'), run: () => { insertContents(editor); } },
    { key: 'footnote', label: t('Footnote'), panel: done => <FootnoteForm editor={editor} done={done} /> },
    line('c'),
    { key: 'details', label: t('Collapsible section'), run: () => insertDetails(editor) },
    { key: 'math', label: t('Equation'), panel: done => <MathForm editor={editor} done={done} /> },
    { key: 'media', label: t('Video and audio'), panel: done => <MediaForm editor={editor} done={done} twitchParent={twitchParent} /> },
  ];
}

export function documentMenus(input: MenuInput): ChromeMenuSpec[] {
  const { t, editing } = input;
  return [
    { key: 'file', label: t('File'), items: fileItems(input) },
    { key: 'edit', label: t('Edit'), items: editItems(input) },
    { key: 'insert', label: t('Insert'), items: editing ? insertItems(input) : [] },
  ];
}
