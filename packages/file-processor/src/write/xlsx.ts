import { loadEngine } from '../base/optional-engine.js';
import type * as Engine from './xlsx-engine.js';

export type { SpreadsheetError, SpreadsheetValue, XlsxCell, XlsxSheet, XlsxExportDocument, XlsxWriteOptions } from './xlsx-engine.js';

const load = () => loadEngine(() => import('./xlsx-engine.js'), 'exceljs');

export const xlsxExporter: typeof Engine.xlsxExporter = {
  types: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  async write(...args) {
    return (await load()).xlsxExporter.write(...args);
  },
};
