import { useCallback, type ReactNode } from 'react';
import { ensureDataTableStyles } from './table-styles.js';
import type { TableCellDisplay } from './table-data.js';

/** Callback ref for a table frame: injects the table rules at commit, before the first paint. */
export function useDataTableStylesRef(): (element: HTMLElement | null) => void {
  return useCallback((element: HTMLElement | null) => {
    if (element) ensureDataTableStyles({ node: element });
  }, []);
}

/**
 * Props for one body or totals cell, shared by both providers so they cannot drift: numeric cells
 * are bare text (right-aligned tabular numbers, never truncated); text cells wrap their value in
 * the truncating span and carry the full value as `title` when it is long.
 */
export function tableCellProps(
  { display, numeric }: { readonly display: TableCellDisplay; readonly numeric: boolean },
  _options: Record<string, never> = {},
): { 'data-numeric': boolean; title?: string; children: ReactNode } {
  if (numeric) return { 'data-numeric': true, children: display.text };
  return {
    'data-numeric': false,
    ...(display.title === undefined ? {} : { title: display.title }),
    children: <span className="jini-ui-data-table-cell-text">{display.text}</span>,
  };
}
