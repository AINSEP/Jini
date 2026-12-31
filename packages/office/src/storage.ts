export type * from './core/storage-contracts.js';
export { OfficeError } from './core/errors.js';
export type { OfficeErrorCode } from './core/errors.js';

export {
  defaultHistoryRetention, previewHistoryRetention,
  historyRetentionNamespace, historyRetentionDefinitions, historyRetentionConfirmation,
  type HistoryRetentionPolicy,
} from './core/history-retention.js';

export { withOfficeUndo, type OfficeUndoPort } from './core/undo.js';
export { deleteTrashedRow } from './core/delete-trashed.js';
