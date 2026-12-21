import type {
  OfficeAbortSignal, OfficeRef, Page, RevisionMatch, RowQuery, SourceRef,
} from './storage.js';

export interface OfficeFile {
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface OfficeChartImage extends OfficeFile {
  readonly width: number;
  readonly height: number;
}

export type ArtifactRef = OfficeRef<'artifact'>;
export type ArtifactLinkRef = OfficeRef<'artifact-link'>;

export interface Artifact {
  readonly ref: ArtifactRef;
  readonly revision: number;
  readonly name: string;
  readonly mimeType: string;
  readonly shared: boolean;
  readonly trashed: boolean;
  readonly source?: SourceRef;
  readonly links?: readonly ArtifactLinkRef[];
}

export type ArtifactQuery = RowQuery<ArtifactRef>;
export type ArtifactPage = Page<Artifact, ArtifactRef>;

export interface ArtifactPreconditions {
  readonly source?: RevisionMatch<SourceRef>;
  /** Match a live destination revision or require absence with null. */
  readonly destination: number | null;
}

export interface ArtifactWrite {
  readonly ref: ArtifactRef;
  readonly file: OfficeFile;
  readonly links?: readonly ArtifactLinkRef[];
  readonly ifMatch: ArtifactPreconditions;
}

export interface ArtifactRename extends RevisionMatch<ArtifactRef> {
  readonly name: string;
}

export interface ArtifactShare extends RevisionMatch<ArtifactRef> {
  readonly shared: boolean;
}

export interface ArtifactTrash extends RevisionMatch<ArtifactRef> {
  readonly trashed: boolean;
}

export interface OfficeArtifacts {
  list(query: ArtifactQuery): Promise<ArtifactPage>;
  get(ref: ArtifactRef): Promise<Artifact | undefined>;
  read(ref: ArtifactRef, signal?: OfficeAbortSignal): Promise<Uint8Array>;
  /** Check preconditions during atomic publication of bytes, metadata and links. */
  save(input: ArtifactWrite, signal?: OfficeAbortSignal): Promise<Artifact>;
  saveBatch(inputs: readonly ArtifactWrite[], signal?: OfficeAbortSignal): Promise<Artifact[]>;
  rename(input: ArtifactRename): Promise<Artifact>;
  setShared(input: ArtifactShare): Promise<void>;
  setTrash(input: ArtifactTrash): Promise<Artifact>;
}

export interface FileDelivery {
  download(file: OfficeFile, signal?: OfficeAbortSignal): Promise<void>;
}

export { createSavedExporter, editorExportInput, officeExportAction } from './export/saved.js';
export type { ArtifactDestination, ExportArtifact, ExportFormat, SavedExportAdapter, SavedExportHost, SavedExportRequest, SavedExportSource } from './export/saved.js';
