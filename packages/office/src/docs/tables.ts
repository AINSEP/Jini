import { OfficeError } from '../core/errors.js';

/** Table edits on the document's HTML, keeping merged cells consistent. Rows and columns count from 1. */

type Cell = { element: Element; row: number; column: number; rows: number; columns: number };

function invalid(message: string): never {
  throw new OfficeError('invalid-range', message);
}

export function tableAt(root: Element, number: number) {
  const tables = root.querySelectorAll('table');
  const table = tables[number - 1];
  if (!table) invalid(`There is no table ${number}. The document has ${tables.length}; doc.read with formatting lists them.`);
  return table;
}

const span = (element: Element, name: 'rowspan' | 'colspan') => Math.max(1, Number(element.getAttribute(name)) || 1);

function setSpan(element: Element, name: 'rowspan' | 'colspan', value: number) {
  if (value > 1) element.setAttribute(name, String(value));
  else element.removeAttribute(name);
  // Stored column widths are listed per spanned column, so a changed span drops them.
  if (name === 'colspan') element.removeAttribute('colwidth');
}

/** Where every cell sits once spans are laid out, as a browser would place it. */
export function tableGrid(table: Element) {
  const rows = Array.from(table.querySelectorAll('tr'));
  const taken: (Cell | undefined)[][] = rows.map(() => []);
  const cells: Cell[] = [];
  rows.forEach((tr, row) => {
    let column = 0;
    for (const element of Array.from(tr.children)) {
      while (taken[row]![column]) column++;
      const cell = { element, row, column, rows: span(element, 'rowspan'), columns: span(element, 'colspan') };
      cells.push(cell);
      for (let r = row; r < Math.min(rows.length, row + cell.rows); r++) {
        for (let c = column; c < column + cell.columns; c++) taken[r]![c] = cell;
      }
      column += cell.columns;
    }
  });
  return { rows, cells, taken, width: Math.max(0, ...taken.map(line => line.length)) };
}

function emptyCell(document: Document, tag = 'td') {
  const cell = document.createElement(tag);
  cell.append(document.createElement('p'));
  return cell;
}

/** Puts `element` into the row before the first cell that starts right of `column`. */
function placeInRow(table: ReturnType<typeof tableGrid>, row: number, column: number, element: Element) {
  const next = table.cells.find(cell => cell.row === row && cell.column >= column && cell.element !== element);
  table.rows[row]!.insertBefore(element, next?.element ?? null);
}

function checkLine(position: number, size: number, what: string) {
  if (position < 1 || position > size) invalid(`Choose a ${what} from 1 to ${size}.`);
}

export function insertRow(element: Element, position: number) {
  const table = tableGrid(element);
  checkLine(position, table.rows.length + 1, 'row position');
  const at = position - 1;
  const crossing = table.cells.filter(cell => cell.row < at && cell.row + cell.rows > at);
  const row = element.ownerDocument.createElement('tr');
  for (let column = 0; column < table.width; column++) {
    if (!crossing.some(cell => cell.column <= column && column < cell.column + cell.columns)) row.append(emptyCell(element.ownerDocument));
  }
  for (const cell of crossing) setSpan(cell.element, 'rowspan', cell.rows + 1);
  if (at < table.rows.length) table.rows[at]!.before(row);
  else table.rows.at(-1)!.after(row);
}

export function insertColumn(element: Element, position: number) {
  const table = tableGrid(element);
  checkLine(position, table.width + 1, 'column position');
  const at = position - 1;
  const crossing = table.cells.filter(cell => cell.column < at && cell.column + cell.columns > at);
  for (const cell of crossing) setSpan(cell.element, 'colspan', cell.columns + 1);
  table.rows.forEach((tr, row) => {
    if (crossing.some(cell => cell.row <= row && row < cell.row + cell.rows)) return;
    const header = Array.from(tr.children).every(cell => cell.tagName === 'TH');
    placeInRow(table, row, at, emptyCell(element.ownerDocument, header ? 'th' : 'td'));
  });
}

export function deleteRows(element: Element, first: number, count: number) {
  for (let done = 0; done < count; done++) deleteRow(element, first);
}

function deleteRow(element: Element, position: number) {
  const table = tableGrid(element);
  checkLine(position, table.rows.length, 'row');
  if (table.rows.length === 1) invalid('A table needs at least one row. Remove the whole table instead.');
  const at = position - 1;
  for (const cell of table.cells) {
    if (cell.row > at || cell.row + cell.rows <= at) continue;
    if (cell.row < at) setSpan(cell.element, 'rowspan', cell.rows - 1);
    else if (cell.rows > 1) {
      // A merged cell starting here moves down to the next row it covers.
      setSpan(cell.element, 'rowspan', cell.rows - 1);
      placeInRow(table, at + 1, cell.column, cell.element);
    }
  }
  table.rows[at]!.remove();
}

export function deleteColumns(element: Element, first: number, count: number) {
  for (let done = 0; done < count; done++) deleteColumn(element, first);
}

function deleteColumn(element: Element, position: number) {
  const table = tableGrid(element);
  checkLine(position, table.width, 'column');
  if (table.width === 1) invalid('A table needs at least one column. Remove the whole table instead.');
  const at = position - 1;
  for (const cell of table.cells) {
    if (cell.column > at || cell.column + cell.columns <= at) continue;
    if (cell.columns > 1) setSpan(cell.element, 'colspan', cell.columns - 1);
    else cell.element.remove();
  }
}

/** Turns cells into header cells, or back when they all are headers already. */
export function toggleHeader(element: Element, pick: { row?: number | undefined; column?: number | undefined }) {
  const table = tableGrid(element);
  const chosen = table.cells.filter(cell => (pick.row === undefined || (cell.row < pick.row && cell.row + cell.rows >= pick.row))
    && (pick.column === undefined || (cell.column < pick.column && cell.column + cell.columns >= pick.column)));
  if (!chosen.length) invalid('That row or column is outside the table.');
  const tag = chosen.every(cell => cell.element.tagName === 'TH') ? 'td' : 'th';
  for (const { element: cell } of chosen) {
    const next = cell.ownerDocument.createElement(tag);
    for (const { name, value } of Array.from(cell.attributes)) next.setAttribute(name, value);
    next.append(...cell.childNodes);
    cell.replaceWith(next);
  }
}

export type CellArea = { row: number; column: number; toRow: number; toColumn: number };

function checkRectangle(table: ReturnType<typeof tableGrid>, { row, column, toRow, toColumn }: CellArea) {
  const inside = toRow >= row && toColumn >= column && toRow <= table.rows.length && toColumn <= table.width;
  if (!inside || (toRow === row && toColumn === column)) invalid('Choose a rectangle of at least two cells inside the table.');
}

/** Merges a rectangle of cells into its top-left one, keeping all of their content. */
export function mergeCells(element: Element, { row, column, toRow, toColumn }: CellArea) {
  const table = tableGrid(element);
  checkLine(row, table.rows.length, 'row');
  checkLine(column, table.width, 'column');
  checkRectangle(table, { row, column, toRow, toColumn });
  const inside = table.cells.filter(cell => cell.row < toRow && cell.row + cell.rows >= row && cell.column < toColumn
    && cell.column + cell.columns >= column);
  if (inside.some(cell => cell.row < row - 1 || cell.row + cell.rows > toRow || cell.column < column - 1 || cell.column + cell.columns > toColumn)) {
    invalid('The rectangle cuts through a merged cell. Include all of it or split it first.');
  }
  const [first, ...rest] = inside;
  for (const cell of rest) {
    if (cell.element.textContent?.trim()) first!.element.append(...cell.element.childNodes);
    cell.element.remove();
  }
  setSpan(first!.element, 'rowspan', toRow - row + 1);
  setSpan(first!.element, 'colspan', toColumn - column + 1);
}

export function splitCell(element: Element, row: number, column: number) {
  const table = tableGrid(element);
  const cell = table.taken[row - 1]?.[column - 1];
  if (!cell || (cell.rows === 1 && cell.columns === 1)) invalid('Choose a merged cell to split.');
  setSpan(cell.element, 'rowspan', 1);
  setSpan(cell.element, 'colspan', 1);
  for (let r = cell.row; r < cell.row + cell.rows; r++) {
    for (let c = cell.column; c < cell.column + cell.columns; c++) {
      if (r === cell.row && c === cell.column) continue;
      placeInRow(table, r, c, emptyCell(element.ownerDocument));
    }
  }
}
