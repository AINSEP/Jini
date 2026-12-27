export * from './spreadsheets/model.js';
export * from './spreadsheets/ports.js';
export * from './spreadsheets/repository.js';
export { describeFeatures, sheetFeatures, xlsxExportWarnings, type FeatureKind, type SheetFeatures } from './spreadsheets/features.js';
export { bounds, emptyWorksheet, patchWorkbook, readRange, type WorkbookPatchOptions } from './spreadsheets/ranges.js';
export { createSheets } from './spreadsheets/service.js';
export { convertSavedGrid, type OriginalWorkbook, type SavedGridKeys } from './spreadsheets/saved-grid.js';
export { sheetFormat, sheetLimits, type SheetLimits } from './spreadsheets/limits.js';

/** The spreadsheet entry point was reserved for the Workbook model. This alias supplies that model to existing consumers. */
export type { SheetDocument as Workbook } from './spreadsheets/ports.js';
export { createSpreadsheetLibrary } from './spreadsheets/library.js';
export type { SpreadsheetLibraryHost, SpreadsheetLibrarySource } from './spreadsheets/library.js';
