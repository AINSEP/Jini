import { loadEngine } from '../base/optional-engine.js';
import type * as Engine from './xlsx-engine.js';

export type { SpreadsheetError, SpreadsheetValue, XlsxCell, XlsxSheet, XlsxArchiveBudget } from './xlsx-engine.js';

const load = () => loadEngine(() => import('./xlsx-engine.js'), 'exceljs');

export async function readXlsx(...args: Parameters<typeof Engine.readXlsx>): ReturnType<typeof Engine.readXlsx> {
  return (await load()).readXlsx(...args);
}

export const xlsxExtractor: typeof Engine.xlsxExtractor = {
  types: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  async extract(...args) {
    return (await load()).xlsxExtractor.extract(...args);
  },
};
