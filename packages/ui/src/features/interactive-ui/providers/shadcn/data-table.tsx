import { useMemo, useState } from 'react';
import type { DataTableProps as NativeDataTableProps } from '../native/data-table.js';
import {
  type DataTableColumn, getNumericColumnKeys, numericColumnFractionDigits, sortTableRows, tableCellDisplay, tableTotalsCells, type TableSort,
} from '../../table-data.js';
import { tableCellProps, useDataTableStylesRef } from '../../table-cell.js';
import { clickableRowProps } from '../../table-row-activation.js';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from './table.js';

/** Header glyph per column sort state; `none` marks a sortable but unsorted column. */
const SORT_GLYPHS: Record<TableSort['direction'] | 'none', string> = { ascending: '↑', descending: '↓', none: '↕' };

export interface DataTableProps extends NativeDataTableProps {
  /** Local header sorting; defaults to true. Initial row order is always preserved. */
  readonly sortable?: boolean;
  /** Opt-in local paging; omitted means all rows, preserving existing callers. */
  readonly pageSize?: number;
}

function resolveTablePage({ pageSize, rowCount, requestedPage }: {
  readonly pageSize: DataTableProps['pageSize'];
  readonly rowCount: number;
  readonly requestedPage: number;
}, _options = {}) {
  if (pageSize === undefined || !Number.isInteger(pageSize) || pageSize <= 0) return null;
  const pageCount = Math.max(1, Math.ceil(rowCount / pageSize));
  // Clamp during render so a smaller result set never shows a stale, empty page.
  const page = Math.min(requestedPage, pageCount - 1);
  return { pageCount, page, start: page * pageSize, end: Math.min((page + 1) * pageSize, rowCount) };
}

/** Composes shadcn's real `table.tsx` primitives into the same `columns`/`rows`/`onRowClick` contract `native.data-table` exposes. */
export function DataTable({
  columns, rows, totals, onRowClick, sortable = true, pageSize, useDataTableStylesRefHook = useDataTableStylesRef,
}: DataTableProps) {
  const stylesRef = useDataTableStylesRefHook();
  const [sort, setSort] = useState<TableSort | null>(null);
  const [requestedPage, setPage] = useState(0);
  const numericKeys = useMemo(() => getNumericColumnKeys({ columns, rows }), [columns, rows]);
  const fractionDigits = useMemo(
    () => numericColumnFractionDigits({ columns, rows, totals, numericKeys }), [columns, rows, totals, numericKeys],
  );
  const activeSort = sortable && columns.some((column) => column.key === sort?.key) ? sort : null;
  const sortedRows = useMemo(() => sortTableRows({ rows, sort: activeSort, numericKeys }), [rows, activeSort, numericKeys]);
  const pagination = resolveTablePage({ pageSize, rowCount: rows.length, requestedPage });
  const visibleRows = pagination ? sortedRows.slice(pagination.start, pagination.end) : sortedRows;

  return (
    <div ref={stylesRef} className="jini-ui-data-table-frame" data-table-provider="shadcn">
      <Table className="jini-ui-data-table">
        <TableHeader><TableRow>
          {columns.map((column) => <ColumnHeading key={column.key} column={column} sort={activeSort}
            sortable={sortable} numeric={numericKeys.has(column.key)} onSort={(next) => { setSort(next); setPage(0); }} />)}
        </TableRow></TableHeader>
        <TableBody>
          {rows.length === 0 && <TableRow><TableCell className="jini-ui-data-table-empty" colSpan={columns.length}>No results.</TableCell></TableRow>}
          {visibleRows.map(({ row, index }) => (
            <TableRow key={index} {...clickableRowProps({ row, index }, { onRowClick })}>
              {columns.map((column) => {
                const numeric = numericKeys.has(column.key);
                return <TableCell key={column.key} {...tableCellProps({ display: tableCellDisplay({ value: row[column.key], numeric, fractionDigits: fractionDigits.get(column.key) }), numeric })} />;
              })}
            </TableRow>
          ))}
        </TableBody>
        {totals && (
          <TableFooter>
            <TableRow className="jini-ui-data-table-totals">
              {tableTotalsCells({ columns, totals, numericKeys, fractionDigits }).map(({ key, numeric, ...display }, index) => index === 0
                ? <TableHead key={key} scope="row" {...tableCellProps({ display, numeric })} />
                : <TableCell key={key} {...tableCellProps({ display, numeric })} />)}
            </TableRow>
          </TableFooter>
        )}
      </Table>
      {pagination && (
        <div className="jini-ui-data-table-pagination">
          <span aria-live="polite">{rows.length === 0 ? 0 : pagination.start + 1}–{pagination.end} of {rows.length} rows</span>
          <div className="jini-ui-data-table-pagination-controls">
            <button type="button" aria-label="Previous page" disabled={pagination.page === 0} onClick={() => setPage(pagination.page - 1)}>Previous</button>
            <button type="button" aria-label="Next page" disabled={pagination.page >= pagination.pageCount - 1} onClick={() => setPage(pagination.page + 1)}>Next</button>
          </div>
        </div>
      )}
    </div>
  );
}

function ColumnHeading({ column, sort, sortable, numeric, onSort }: {
  column: DataTableColumn;
  sort: TableSort | null;
  sortable: boolean;
  numeric: boolean;
  onSort: (sort: TableSort) => void;
}) {
  const direction = sort?.key === column.key ? sort.direction : undefined;
  return (
    <TableHead scope="col" data-numeric={numeric} aria-sort={sortable ? (direction ?? 'none') : undefined}>
      {sortable ? (
        <button type="button" className="jini-ui-data-table-sort" onClick={() => onSort({
          key: column.key, direction: direction === 'ascending' ? 'descending' : 'ascending',
        })}>
          <span>{column.label}</span>
          <span aria-hidden="true">{SORT_GLYPHS[direction ?? 'none']}</span>
        </button>
      ) : column.label}
    </TableHead>
  );
}
