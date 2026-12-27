import type { EditHistory } from './history.js';
import type { EditTarget } from './target.js';
import type { ApplyOutcome } from './types.js';
import type { ProposedEdit } from './apply.js';

/** Creates name a relative path; existing files use the same canonical path as PartId. */
export type FileChange =
  | { readonly op: 'create'; readonly relativePath: string; readonly content: string }
  | { readonly op: 'replace'; readonly id: string; readonly content: string }
  | { readonly kind: 'create' | 'replace'; readonly path: string; readonly bytes: Uint8Array }
  | { readonly op: 'delete'; readonly id: string };
export interface RevisionToken {
  readonly revisionId: string;
  readonly generation: number;
}
export interface ProjectDiagnostic {
  readonly code: string;
  readonly message: string;
  readonly relativePath?: string;
}
/** Byte reads return copies, so a validator cannot mutate the eventual commit. */
export interface ProjectCandidate {
  readonly paths: readonly string[];
  readBytes(input: { readonly relativePath: string }, options?: Record<string, never>): Promise<Uint8Array>;
}
export interface ProjectValidator {
  validate(input: { readonly candidate: ProjectCandidate; readonly signal: AbortSignal }, options?: Record<string, never>): Promise<{
    readonly ok: boolean;
    readonly diagnostics?: readonly ProjectDiagnostic[];
  }>;
}
export type ProjectErrorCode = 'CONFLICT' | 'INVALID_PATH' | 'INVALID_CHANGE' | 'LIMIT' |
  'TEXT_BYTE_LIMIT' | 'BINARY_BYTE_LIMIT' | 'CANCELLED' | 'VALIDATION' | 'STORAGE' | 'CORRUPT' | 'CLOSED' | 'SNAPSHOT_EXPIRED';
/** Stable project-boundary errors; native causes remain available to the host. */
export class ProjectError extends Error {
  constructor(input: { code: ProjectErrorCode; message: string; cause?: unknown }) {
    super(input.message, { cause: input.cause });
    this.name = 'ProjectError';
    this.code = input.code;
  }
  readonly code: ProjectErrorCode;
}
export interface ProjectLimits {
  readonly maxFiles: number;
  readonly maxFileBytes: number;
  /** UTF-8 bytes per text change, default 2 MiB. */
  readonly maxTextBytes?: number;
  /** Bytes per binary change, default 2 MiB. */
  readonly maxBinaryBytes?: number;
  readonly maxTreeBytes: number;
  /** Path segments per file, unrestricted by default. */
  readonly maxDepth: number;
  /** UTF-16 code units per relative path, unrestricted by default. Filesystem limits still apply. */
  readonly maxPathLength?: number;
  /** Changed files per turn, unrestricted by default. */
  readonly maxChanges: number;
  readonly validationTimeoutMs: number;
}
export type TurnResult = {
  readonly status: 'committed' | 'unchanged' | 'rejected';
  readonly revision: RevisionToken;
  readonly diagnostics: readonly ProjectDiagnostic[];
};
export interface ProjectSnapshot { readonly revisionId: string }
/** A saved file that is not valid UTF-8. `sha256` is the lowercase hex digest of its exact bytes. */
export interface RevisionBinary {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
}
/** Every file of one saved revision, once: UTF-8 files in `parts`, all others in `binaries`, sorted by path. */
export interface RevisionContents {
  readonly revisionId: string;
  readonly parts: Readonly<Record<string, string>>;
  readonly binaries: readonly RevisionBinary[];
}
/** A working-tree file the project leaves unmanaged because its name cannot be written back portably.
 * It stays on disk untouched and is absent from every revision. A host that exports the project should
 * refuse when its application source imports one of these paths.
 */
export interface SkippedProjectFile {
  readonly relativePath: string;
  readonly code: 'INVALID_PATH';
  readonly message: string;
}
export interface FileTreeProject {
  readonly target: EditTarget;
  readonly history: EditHistory;
  getRevision(): Promise<RevisionToken>;
  /** Captures external edits as an ordinary undoable revision, without rewriting the tree.
   * Metadata-only capture skips reading the objects for unchanged working files.
   */
  capture(options?: { readonly metadataOnly?: boolean }): Promise<RevisionToken>;
  /** Files the latest working-tree capture left out, in listing order. Call capture() first to refresh. */
  listSkippedFiles(): Promise<readonly SkippedProjectFile[]>;
  applyTurn(input: { readonly expectedRevision: RevisionToken; readonly changes: readonly FileChange[] },
    options?: { readonly label?: string; readonly signal?: AbortSignal }): Promise<TurnResult>;
  /** Session adapter: replacements share the same whole-candidate validation and history. */
  applyEdits(input: { readonly edits: readonly ProposedEdit[] }, options?: { readonly label?: string }): Promise<readonly ApplyOutcome[]>;
  snapshot(): Promise<ProjectSnapshot>;
  restore(input: { readonly snapshot: ProjectSnapshot }, options?: { readonly label?: string }): Promise<RevisionToken>;
  /** Reads a saved revision without capturing or changing the working tree.
   * When paths are supplied, only exact matching manifest paths are loaded.
   * @throws ProjectError SNAPSHOT_EXPIRED when the revision is no longer retained.
   */
  readRevision(input: { readonly revisionId: string; readonly paths?: readonly string[] }): Promise<RevisionContents>;
  /** Lists saved files from the manifest without loading their contents. */
  listRevisionFiles?(input: { readonly revisionId: string }): Promise<readonly {
    readonly path: string; readonly sha256: string; readonly size: number;
  }[]>;
  /** Retains a snapshot beyond history until the host releases this receipt's pin. */
  pinRevision?(input: { readonly revisionId: string; readonly pinId: string }): Promise<void>;
  /** Releases only the named pin for this revision. Retrying a release is safe. */
  releaseRevisionPin?(input: { readonly revisionId: string; readonly pinId: string }): Promise<void>;
  /** Returns a copy of one file's exact bytes, text or binary, as saved in that revision.
   * @throws ProjectError SNAPSHOT_EXPIRED when the revision is no longer retained.
   * @throws ProjectError INVALID_PATH when the revision has no file at that path.
   */
  readBytes(input: { readonly revisionId: string; readonly relativePath: string }): Promise<Uint8Array>;
  close(): Promise<void>;
}
