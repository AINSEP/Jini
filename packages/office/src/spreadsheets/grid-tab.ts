import type { IWorkbookData } from '@univerjs/core';
import { OfficeError } from '../core/errors.js';

/** The tab of a saved grid with this name. */
export function gridTab(grid: Partial<IWorkbookData>, name: string) {
  const id = grid.sheetOrder?.find(value => grid.sheets?.[value]?.name === name);
  const tab = id && grid.sheets?.[id];
  if (!tab) throw new OfficeError('invalid-range', 'Choose an existing worksheet.');
  return { id, tab };
}
