/**
 * @module @jini-ai/memory
 *
 * Generic daemon-side memory/notes capability: a frontmatter-backed note
 * store (`note-store.ts`), a bounded extraction-attempt log
 * (`extraction-log.ts`), a pure self-verify scorecard enforcer
 * (`verify.ts`), and the verification record log. See `archived provenance ledger` for provenance and the
 * scope decisions (what was generalized vs. explicitly left OD-side).
 */
export type { EntryFrontmatter } from './entry-frontmatter.js';
export { parseEntryFrontmatter, renderEntryFrontmatter } from './entry-frontmatter.js';

export type {
  NoteChangeEvent,
  NoteChangeKind,
  NoteEntry,
  NoteEntrySummary,
  NoteStore,
  NoteStoreConfig,
  NoteStoreOptions,
  NoteTreeNode,
  NoteStoreFilesystemPort,
  NoteStoreOptionalArgs,
  NoteUpsertInput,
  NoteTreePatch,
} from './note-store.js';
export { createNoteStore, NoteStoreConfigError } from './note-store.js';
export type { ExtractionLog, ExtractionPhase, ExtractionProvider, ExtractionRecord } from './extraction-log.js';
export { createExtractionLog } from './extraction-log.js';

export type {
  ActiveRuleForVerify,
  EnforceVerifyInput,
  VerifyLog,
  VerifyRecord,
  VerifyResult,
  VerifyScorecard,
  VerifyScorecardRow,
  VerifyScorecardRowStatus,
  VerifyStatus,
} from './verify.js';
export { createVerifyLog, enforceVerify } from './verify.js';
