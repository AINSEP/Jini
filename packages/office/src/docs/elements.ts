import { OfficeError } from '../core/errors.js';
import type { DocumentPatch } from './types.js';
import { deleteColumns, deleteRows, insertColumn, insertRow, mergeCells, splitCell, tableAt, tableGrid, toggleHeader } from './tables.js';

/** Page setup, header and footer, comments, footnotes, contents, breaks, section moves and table edits. */

type Patch<Op extends DocumentPatch['op']> = Extract<DocumentPatch, { op: Op }>;
export type SectionBlocks = (root: HTMLElement, section: number) => Element[];

function invalid(message: string): never {
  throw new OfficeError('invalid-range', message);
}

const headings = 'h1,h2,h3,h4,h5,h6';
const pageNode = 'div[data-page-size]';
const region = (name: 'header' | 'footer') => `div[data-page-region="${name}"]`;

/** Puts blocks after a numbered section (0 is the start), or at the end but above the page footer. */
export function placeBlocks(root: HTMLElement, blocks: Node[], afterSection: number | undefined, sectionBlocks: SectionBlocks) {
  if (afterSection === 0) {
    const top = root.querySelector(`:scope > ${region('header')}`) ?? root.querySelector(`:scope > ${pageNode}`);
    if (top) top.after(...blocks);
    else root.prepend(...blocks);
    return;
  }
  const last = afterSection === undefined ? undefined : sectionBlocks(root, afterSection).filter(block => !block.matches(region('footer'))).at(-1);
  if (last) return last.after(...blocks);
  const footer = root.querySelector(`:scope > ${region('footer')}`);
  if (footer) footer.before(...blocks);
  else root.append(...blocks);
}

const pageAttributes = { size: 'data-page-size', margin: 'data-page-margin', orientation: 'data-orientation' } as const;
const pageDefaults = { size: 'letter', margin: 'normal', orientation: 'portrait' };

function setPageProperties(root: HTMLElement, patch: Patch<'doc.page'>) {
  if (!patch.size && !patch.margin && !patch.orientation) return;
  let page = root.querySelector(`:scope > ${pageNode}`);
  if (!page) {
    page = root.ownerDocument.createElement('div');
    for (const [name, attribute] of Object.entries(pageAttributes)) page.setAttribute(attribute, pageDefaults[name as keyof typeof pageDefaults]);
    page.setAttribute('hidden', '');
    root.prepend(page);
  }
  for (const [name, attribute] of Object.entries(pageAttributes)) {
    const value = patch[name as keyof typeof pageAttributes];
    if (value) page.setAttribute(attribute, value);
  }
}

function setRegion(root: HTMLElement, name: 'header' | 'footer', text: string | undefined) {
  if (text === undefined) return;
  root.querySelector(`:scope > ${region(name)}`)?.remove();
  if (!text) return;
  const element = root.ownerDocument.createElement('div');
  element.setAttribute('data-page-region', name);
  text.split(/\r?\n/u).forEach((line, index) => {
    if (index) element.append(root.ownerDocument.createElement('br'));
    element.append(root.ownerDocument.createTextNode(line));
  });
  const page = root.querySelector(`:scope > ${pageNode}`);
  if (name === 'footer') root.append(element);
  else if (page) page.after(element);
  else root.prepend(element);
}

export function setPage(root: HTMLElement, patch: Patch<'doc.page'>) {
  if ([patch.size, patch.margin, patch.orientation, patch.header, patch.footer].every(value => value === undefined)) {
    throw new OfficeError('invalid-data', 'Supply a paper size, margin, orientation, header or footer.');
  }
  setPageProperties(root, patch);
  setRegion(root, 'header', patch.header);
  setRegion(root, 'footer', patch.footer);
}

/** The table of contents, listing every heading. An existing one is refreshed where it stands. */
function insertContents(root: HTMLElement, afterSection: number | undefined, sectionBlocks: SectionBlocks) {
  const document = root.ownerDocument;
  const found = Array.from(root.querySelectorAll(headings)).filter(heading => heading.textContent?.trim() && !heading.closest('nav'));
  if (!found.length) invalid('Add a heading before inserting a table of contents.');
  const contents = document.createElement('nav');
  contents.setAttribute('data-document-contents', 'true');
  for (const heading of found) {
    const line = document.createElement('p');
    const indent = Number(heading.tagName[1]) - 1;
    if (indent) line.setAttribute('style', `margin-inline-start: ${indent * 24}px`);
    line.textContent = heading.textContent;
    contents.append(line);
  }
  const existing = root.querySelector('nav[data-document-contents]');
  if (existing) return existing.replaceWith(contents);
  placeBlocks(root, [contents], afterSection ?? 0, sectionBlocks);
}

function insertBreak(root: HTMLElement, patch: Patch<'doc.insert_element'>, sectionBlocks: SectionBlocks) {
  const element = root.ownerDocument.createElement(patch.element === 'page_break' ? 'div' : 'hr');
  if (patch.element === 'page_break') element.setAttribute('data-page-break', 'true');
  placeBlocks(root, [element], patch.afterSection, sectionBlocks);
}

/** Finds the phrase a comment or footnote belongs to; `wrap` receives its text nodes. */
export type LocatePhrase = (root: HTMLElement, find: string, occurrence: number | undefined) => Text[];

export function insertElement(root: HTMLElement, patch: Patch<'doc.insert_element'>, sectionBlocks: SectionBlocks, locate: LocatePhrase) {
  if (patch.element === 'table_of_contents') return insertContents(root, patch.afterSection, sectionBlocks);
  if (patch.element === 'page_break' || patch.element === 'horizontal_rule') return insertBreak(root, patch, sectionBlocks);
  const { element, find, text } = patch;
  if (!find || !text?.trim()) throw new OfficeError('invalid-data', `A ${element} needs find (the phrase it belongs to) and text.`);
  const nodes = locate(root, find, patch.occurrence);
  const document = root.ownerDocument;
  if (element === 'footnote') {
    const note = document.createElement('sup');
    note.setAttribute('data-footnote', text.trim());
    note.setAttribute('title', text.trim());
    note.textContent = '†';
    nodes.at(-1)!.after(note);
    return;
  }
  for (const node of nodes) {
    const comment = document.createElement('span');
    comment.setAttribute('data-document-comment', text.trim());
    comment.setAttribute('title', text.trim());
    node.replaceWith(comment);
    comment.append(node);
  }
}

/** Comments in reading order. One comment over several formatting runs is several spans with the same text. */
export function commentGroups(root: Element) {
  const groups: Element[][] = [];
  for (const span of root.querySelectorAll('span[data-document-comment]')) {
    const last = groups.at(-1)?.at(-1);
    const joined = last && last.getAttribute('data-document-comment') === span.getAttribute('data-document-comment')
      && last.closest('p,li,td,th,h1,h2,h3,h4,h5,h6') === span.closest('p,li,td,th,h1,h2,h3,h4,h5,h6');
    if (joined) groups.at(-1)!.push(span);
    else groups.push([span]);
  }
  return groups;
}

const removable = { footnote: 'sup[data-footnote]', page_break: '[data-page-break]', horizontal_rule: 'hr',
  table_of_contents: 'nav[data-document-contents]', table: 'table' } as const;

function nth<T>(items: T[], index: number, what: string) {
  const item = items[index - 1];
  if (!item) invalid(`There is no ${what} ${index}. The document has ${items.length}; doc.read with formatting lists them.`);
  return item;
}

function removeTableLines(root: HTMLElement, patch: Patch<'doc.remove_element'>) {
  if (patch.table === undefined) throw new OfficeError('invalid-data', 'Supply the table number.');
  const table = tableAt(root, patch.table);
  const remove = patch.element === 'table_rows' ? deleteRows : deleteColumns;
  remove(table, patch.index ?? 1, patch.count ?? 1);
}

export function removeElement(root: HTMLElement, patch: Patch<'doc.remove_element'>) {
  const { element } = patch;
  if (element === 'table_rows' || element === 'table_columns') return removeTableLines(root, patch);
  const name = element.replaceAll('_', ' ');
  if (element === 'comment') {
    for (const span of nth(commentGroups(root), patch.index ?? 1, name)) span.replaceWith(...span.childNodes);
    return;
  }
  nth(Array.from(root.querySelectorAll(removable[element])), patch.index ?? 1, name).remove();
}

type TablePatch = Patch<'doc.edit_table'>;

function cellPosition({ action, row, column }: TablePatch) {
  if (row === undefined || column === undefined) throw new OfficeError('invalid-data', `Supply row and column for ${action}.`);
  return { row, column };
}

const tableActions: Record<TablePatch['action'], (table: Element, patch: TablePatch) => void> = {
  insert_row: (table, patch) => insertRow(table, patch.row ?? tableGrid(table).rows.length + 1),
  insert_column: (table, patch) => insertColumn(table, patch.column ?? tableGrid(table).width + 1),
  toggle_header_row: (table, patch) => toggleHeader(table, { row: patch.row ?? 1 }),
  toggle_header_column: (table, patch) => toggleHeader(table, { column: patch.column ?? 1 }),
  toggle_header_cell: (table, patch) => toggleHeader(table, cellPosition(patch)),
  split_cell: (table, patch) => {
    const { row, column } = cellPosition(patch);
    splitCell(table, row, column);
  },
  merge_cells: (table, patch) => {
    const { row, column } = cellPosition(patch);
    mergeCells(table, { row, column, toRow: patch.toRow ?? row, toColumn: patch.toColumn ?? column });
  },
};

export function editTable(root: HTMLElement, patch: TablePatch) {
  tableActions[patch.action](tableAt(root, patch.table), patch);
}

export function moveSection(root: HTMLElement, patch: Patch<'doc.move_section'>, sectionBlocks: SectionBlocks) {
  const moving = sectionBlocks(root, patch.section).filter(block => !block.matches(region('footer')));
  if (patch.before === undefined) return placeBlocks(root, moving, undefined, sectionBlocks);
  const target = sectionBlocks(root, patch.before)[0]!;
  if (moving.includes(target)) invalid('A section cannot move before itself or one of its own subsections.');
  target.before(...moving);
}

/** Lays out a section's text in columns; 1 removes them. The heading stays outside so sections keep their numbers. */
export function setColumns(root: HTMLElement, section: number | undefined, count: 1 | 2 | 3, sectionBlocks: SectionBlocks) {
  const blocks = section === undefined ? Array.from(root.children) : sectionBlocks(root, section);
  const body = blocks.flatMap(block => block.matches('section[data-columns]') ? Array.from(block.children) : [block]);
  for (const wrapper of blocks.filter(block => block.matches('section[data-columns]'))) wrapper.replaceWith(...wrapper.childNodes);
  if (count === 1) return;
  const groups: Element[][] = [[]];
  for (const block of body) {
    if (block.matches(`${headings},${pageNode},${region('header')},${region('footer')}`)) groups.push([]);
    else groups.at(-1)!.push(block);
  }
  for (const group of groups.filter(found => found.length)) {
    const wrapper = root.ownerDocument.createElement('section');
    wrapper.setAttribute('data-columns', String(count));
    group[0]!.before(wrapper);
    wrapper.append(...group);
  }
}

/** The page settings, comments, footnotes and tables a command can name by number. */
export function describeElements(root: Element) {
  const page = root.querySelector(`:scope > ${pageNode}`);
  const text = (name: 'header' | 'footer') => root.querySelector(`:scope > ${region(name)}`)?.textContent ?? undefined;
  const found = {
    page: page && { size: page.getAttribute('data-page-size'), margin: page.getAttribute('data-page-margin'), orientation: page.getAttribute('data-orientation') },
    header: text('header'),
    footer: text('footer'),
    comments: commentGroups(root).map((spans, index) => ({ comment: index + 1, on: spans.map(span => span.textContent).join(''),
      text: spans[0]!.getAttribute('data-document-comment') })),
    footnotes: Array.from(root.querySelectorAll('sup[data-footnote]'), (note, index) => ({ footnote: index + 1, text: note.getAttribute('data-footnote') })),
    tables: Array.from(root.querySelectorAll('table'), (table, index) => {
      const grid = tableGrid(table);
      return { table: index + 1, rows: grid.rows.length, columns: grid.width };
    }),
  };
  return Object.fromEntries(Object.entries(found).filter(([, value]) => value !== undefined && value !== null && !(Array.isArray(value) && !value.length)));
}
