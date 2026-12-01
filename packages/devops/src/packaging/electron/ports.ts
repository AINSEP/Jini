import type { AsarHeaderNode } from "@jini-ai/core/contracts/site/packaging-electron";

export interface FileInfo { kind: 'file' | 'directory' | 'other'; mtimeMs: number; diskBytes: number }
/** lstat semantics for stat; copy may dereference package symlinks as explicitly requested. */
export interface PackagingFilesystemPort {
  exists(required: { path: string }): boolean;
  read(required: { path: string }): Uint8Array;
  stat(required: { path: string }): FileInfo;
  entries(required: { path: string }): readonly string[];
  realpath(required: { path: string }): string;
  copy(required: { from: string; to: string }, optional?: { dropNestedModules?: boolean; exclude?: (required: { path: string; directory: boolean }) => boolean }): void;
  remove(required: { path: string }): void;
}
export interface PackageResolverPort { resolve(required: { fromDirectory: string; packageName: string }): string | undefined }
export interface ArchiveReaderPort {
  header(required: { archivePath: string }): { files?: Record<string, AsarHeaderNode> };
  read(required: { archivePath: string; entryPath: string }): Uint8Array;
}
/** Must parse static imports, re-exports and literal dynamic imports using an AST, ignoring comments. */
export interface ImportReaderPort {
  imports(required: { file: string; source: string }): readonly string[];
  references?(required: { file: string; source: string }): readonly { specifier: string; kind: 'import' | 'require'; line: number; deferred: boolean }[];
}
export interface RuntimeResolverPort {
  resolve(required: { fromFile: string; specifier: string; kind: 'import' | 'require' }): string;
}
export interface ImportAliasPort { resolve(required: { specifier: string; fromFile: string; distDir: string }): string | undefined }
