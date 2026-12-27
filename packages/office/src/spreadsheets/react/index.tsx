/// <reference lib="dom" />
import { useState, type FormEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { ChromeItem } from '../../core/chrome/menu.js';
import { IconButton, MenuRow, ToolRow, type ChromeMenuSpec, type ToolItem } from '../../core/chrome/rows.js';
import { OfficeError } from '../../core/errors.js';
import type { SheetGridCommand } from '../univer.js';
import { sheetMenuCopy } from './copy.js';

export { sheetMenuCopy } from './copy.js';

import { sheetChartStyles, type SheetChartStyle } from '../model.js';

export type { SheetChartStyle };

const chartStyleNames: Record<SheetChartStyle, string> = { bar: 'Bar', 'stacked-bar': 'Stacked bar', line: 'Line', area: 'Area', pie: 'Pie',
  donut: 'Donut', scatter: 'Scatter' };

/**
 * What the sheet's menu row can do. `run` is the grid's own command runner. Every other action belongs to the
 * host, and its menu item appears only when the host supplies it.
 */
export interface SheetChrome {
  run?: ((command: SheetGridCommand, options?: { values?: string[] }) => Promise<unknown> | void) | undefined;
  status?: string | undefined;
  undoSaved?: (() => void) | undefined;
  details?: (() => void) | undefined;
  exportXlsx?: (() => Promise<unknown> | void) | undefined;
  exportCsv?: (() => Promise<unknown> | void) | undefined;
  importFile?: (() => Promise<unknown> | void) | undefined;
  rename?: (() => Promise<unknown> | void) | undefined;
  duplicate?: (() => Promise<unknown> | void) | undefined;
  trash?: (() => Promise<unknown> | void) | undefined;
  addChart?: ((chart: { title: string; style: SheetChartStyle }) => Promise<unknown> | void) | undefined;
  onError?: ((error: unknown) => void) | undefined;
}

export interface SheetMenuRowProps {
  chrome: SheetChrome;
  locale?: string | undefined;
  t?: ((message: string) => string) | undefined;
  /** Extra host icon buttons, after undo and file details. */
  children?: ReactNode;
}

const commandItems = {
  edit: [['undo', 'Undo'], ['redo', 'Redo'], null, ['copy', 'Copy'], ['paste', 'Paste'], ['copy-format', 'Copy formatting'],
    ['clear-format', 'Clear formatting'], null, ['find-replace', 'Find and replace'], ['crosshair', 'Highlight row and column']],
  insert: [['insert-row-above', 'Row above'], ['insert-row-below', 'Row below'], ['insert-column-left', 'Column left'],
    ['insert-column-right', 'Column right'], ['new-sheet', 'New sheet'], null, ['sort-asc', 'Sort A to Z'], ['sort-desc', 'Sort Z to A'],
    ['filter', 'Filter'], null, ['link', 'Link'], ['comment', 'Comment'], ['note', 'Note'], ['picture', 'Picture'], ['table', 'Table'],
    null, ['conditional-format', 'Conditional formatting'], ['checkbox', 'Checkbox'], ['data-validation', 'Data validation']],
} as const satisfies Record<string, readonly (readonly [SheetGridCommand, string] | null)[]>;

function ChartForm({ t, submit }: { t: (message: string) => string; submit: (title: string, style: SheetChartStyle) => void }) {
  const [title, setTitle] = useState('');
  const [style, setStyle] = useState<SheetChartStyle>('bar');
  return <form onSubmit={(event: FormEvent) => { event.preventDefault(); if (title.trim()) submit(title.trim(), style); }}>
    <input autoFocus required maxLength={120} aria-label={t('Title')} placeholder={t('Title')} value={title} onChange={event => setTitle(event.target.value)} />
    <select aria-label={t('Chart type')} value={style} onChange={event => setStyle(event.target.value as SheetChartStyle)}>
      {sheetChartStyles.map(value => <option key={value} value={value}>{t(chartStyleNames[value])}</option>)}
    </select>
    <button type="submit" className="jini-office-chrome-item">{t('Add chart')}</button>
  </form>;
}

function DropdownForm({ t, submit }: { t: (message: string) => string; submit: (values: string[]) => void }) {
  const [text, setText] = useState('');
  const values = text.split(',').map(value => value.trim()).filter(Boolean);
  return <form onSubmit={(event: FormEvent) => { event.preventDefault(); if (values.length) submit(values); }}>
    <input autoFocus required aria-label={t('Choices, separated by commas')} placeholder={t('Choices, separated by commas')} value={text}
      onChange={event => setText(event.target.value)} />
    <button type="submit" className="jini-office-chrome-item">{t('Add drop-down')}</button>
  </form>;
}

function menus(chrome: SheetChrome, t: (message: string) => string, attempt: (work: (() => unknown) | undefined) => void): ChromeMenuSpec[] {
  const host = (key: string, label: string, work: (() => Promise<unknown> | void) | undefined): ChromeItem[] =>
    work ? [{ key, label: t(label), run: () => attempt(work) }] : [];
  const commands = (list: readonly (readonly [SheetGridCommand, string] | null)[]) => chrome.run ? list.map((entry, index): ChromeItem =>
    entry ? { key: entry[0], label: t(entry[1]), run: () => attempt(() => chrome.run!(entry[0])) } : { separator: true, key: `line-${index}` }) : [];
  const file = [...host('xlsx', 'Export XLSX', chrome.exportXlsx), ...host('csv', 'Export active tab as CSV', chrome.exportCsv),
    ...host('import', 'Import', chrome.importFile), ...host('rename', 'Rename', chrome.rename),
    ...host('duplicate', 'Duplicate', chrome.duplicate), ...host('trash', 'Move to trash', chrome.trash)];
  const insert = [...commands(commandItems.insert), ...(chrome.run ? [{ key: 'dropdown', label: t('Drop-down list'),
    panel: (close: () => void) => <DropdownForm t={t} submit={values => { close(); attempt(() => chrome.run!('dropdown', { values })); }} /> }] : []),
    ...(chrome.addChart ? [{ key: 'chart', label: t('Chart'),
      panel: (close: () => void) => <ChartForm t={t} submit={(title, style) => { close(); attempt(() => chrome.addChart!({ title, style })); }} /> }] : [])];
  return [{ key: 'file', label: t('File'), items: file }, { key: 'edit', label: t('Edit'), items: commands(commandItems.edit) },
    { key: 'insert', label: t('Insert'), items: insert }];
}

function Glyph({ path }: { path: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={path} />
  </svg>;
}

const quickTools = [
  ['undo', 'Undo', 'M10 6 4 12l6 6M4 12h11a4 4 0 0 1 4 4v2'],
  ['redo', 'Redo', 'm14 6 6 6-6 6m6-6H9a4 4 0 0 0-4 4v2'],
  null,
  ['filter', 'Filter', 'M3 5h18l-7 8v5l-4 2v-7z'],
  ['find-replace', 'Find and replace', 'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0z'],
] as const;

function sheetTools(run: NonNullable<SheetChrome['run']>, t: (message: string) => string,
  attempt: (work: () => unknown) => void): ToolItem[] {
  return quickTools.map(entry => entry ? {
    key: entry[0],
    node: <IconButton label={t(entry[1])} onClick={() => attempt(() => run(entry[0]))}><Glyph path={entry[2]} /></IconButton>,
  } : { key: 'separator', separator: true });
}

/** The sheet's menu row: File, Edit and Insert, the save status, then undo, file details and host buttons. */
export function SheetMenuRow({ chrome, locale, t = message => sheetMenuCopy(locale, message), children }: SheetMenuRowProps) {
  const [failure, setFailure] = useState<string>();
  const attempt = (work: (() => unknown) | undefined) => {
    // A host without its own error handling gets the reason shown under the row.
    const report = (error: unknown) => chrome.onError ? chrome.onError(error)
      : setFailure(error instanceof OfficeError ? error.message : t('The action could not be completed.'));
    setFailure(undefined);
    try {
      void Promise.resolve(work?.()).catch(report);
    } catch (error) {
      report(error);
    }
  };
  return <><MenuRow menus={menus(chrome, t, attempt)} status={chrome.status} label={t('Spreadsheet menu')} backLabel={t('Back')}>
    {chrome.undoSaved && <IconButton label={t('Undo saved edit')} onClick={() => attempt(chrome.undoSaved)}>
      <Glyph path="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" />
    </IconButton>}
    {chrome.details && <IconButton label={t('File details')} onClick={() => attempt(chrome.details)}>
      <Glyph path="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v5M12 8h.01" />
    </IconButton>}
    {children}
  </MenuRow>
  {chrome.run && <ToolRow label={t('Spreadsheet tools')} moreLabel={t('More tools')} items={sheetTools(chrome.run, t, attempt)} />}
  {failure && <p role="alert">{failure}</p>}
  </>;
}

/** For a page that is not built with React: draws the menu row into `element` and redraws it on `update`. */
export function mountSheetMenuRow(element: HTMLElement, props: SheetMenuRowProps) {
  const root = createRoot(element);
  const draw = (next: SheetMenuRowProps) => flushSync(() => root.render(<SheetMenuRow {...next} />));
  draw(props);
  return { update: (chrome: SheetChrome) => draw({ ...props, chrome }), destroy: () => root.unmount() };
}
