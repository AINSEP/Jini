import type { MediaRecord, MediaProvenance, StagedMediaFile, MediaUploadResult } from "./cms-media.js";

export interface MediaToolUploadInput {
  workspaceId: string;
  bytes: Uint8Array;
  filename: string;
  contentType: string;
  createdByPrincipal: string;
  alt?: string | undefined;
  caption?: string | undefined;
  credit?: string | undefined;
  description?: string | undefined;
  provenance?: MediaProvenance;
}

/** Shared model-facing asset details; operation-specific URLs and presentation stay with callers. */
export interface MediaToolSummary {
  id: string;
  createdBy: string | null;
  slug: string;
  title: string;
  alt: string;
  caption: string;
  credit: string;
  /** Absent means never described; an empty string is an explicit clear. */
  description?: string | undefined;
  source?: MediaProvenance | undefined;
  sha256: string;
  status: string;
  version: number;
}

export interface ImportedMediaView extends MediaToolSummary {
  publicUrl: string | null;
  /** Final resolved URL; empty for local files. */
  sourceUrl: string;
}

export interface MediaToolStoragePorts {
  upload(required: { input: MediaToolUploadInput }, optional?: { signal?: AbortSignal }): Promise<MediaUploadResult<MediaRecord>>;
  recordContentType(required: { workspaceId: string; sha256: string; contentType: string }, optional?: Record<string, never>): Promise<void>;
  resolvePublicUrls(required: { assets: readonly MediaRecord[] }, optional?: Record<string, never>): Promise<Map<string, string | null>>;
}

export type MediaStagedUploadInput = Omit<MediaToolUploadInput, "bytes"> & { staged: StagedMediaFile };

export interface MediaLocalImportStoragePorts extends MediaToolStoragePorts {
  canUploadStagedVideo(required: Record<string, never>, optional?: { signal?: AbortSignal }): Promise<boolean>;
  uploadStagedVideo(required: { input: MediaStagedUploadInput }, optional?: { signal?: AbortSignal }): Promise<{ media: MediaRecord }>;
}

export interface MediaImportSourcePorts {
  ordinaryMaxBytes: number;
  withLocalStream<T>(required: {
    rootPath: string; relativePath: string; maxBytes: number;
    consume: (source: { length: number; chunks: AsyncIterable<Uint8Array> }) => Promise<T>;
  }, optional?: { signal?: AbortSignal }): Promise<T>;
  withStagedFile<T>(required: {
    chunks: AsyncIterable<Uint8Array>; byteLength: number; contentType: string;
    consume: (staged: StagedMediaFile) => Promise<T>;
  }, optional?: { signal?: AbortSignal }): Promise<T>;
  fetchRemote(required: { url: string }, optional?: Record<string, never>): Promise<{ bytes: Uint8Array; contentType: string; url: URL }>;
  resolveLocal(required: { root: string; relativePath: string }, optional?: Record<string, never>): { rootPath: string; relativePath: string };
  readLocal(required: { rootPath: string; relativePath: string; maxBytes: number }, optional?: Record<string, never>): Promise<Uint8Array>;
  localReadLimit(required: { relativePath: string }, optional?: Record<string, never>): number;
  validateBytes(required: { source: URL | string; bytes: Uint8Array; bytesTruncated: boolean }, optional?: Record<string, never>): string;
}

export interface MediaImportRefusalPorts {
  isEgressRefusal(required: { error: unknown }, optional?: Record<string, never>): boolean;
  describeEgressRefusal(required: { error: unknown }, optional?: Record<string, never>): { logMessage: string; callerSafeError: Error } | undefined;
  logEgressRefusal(required: { line: string }, optional?: Record<string, never>): void;
  isPathRefusal(required: { error: unknown }, optional?: Record<string, never>): boolean;
}

export interface ImageGenerationCredential {
  readonly apiKey?: string | undefined;
  readonly baseUrl?: string | undefined;
}

export interface GeneratedImageBytes {
  readonly bytes: Uint8Array;
  readonly providerId: string;
  readonly usedStubFallback: boolean;
}

export interface ImageGenerationPorts {
  readSavedSelections(
    required: { workspaceId: string }, optional?: Record<string, never>,
  ): Promise<Readonly<Record<string, { apiKeyConfigured?: boolean; model?: string }>>>;
  readSavedCredential(
    required: { workspaceId: string; providerId: string }, optional?: Record<string, never>,
  ): Promise<ImageGenerationCredential | null>;
  readEnvCredential(
    required: { providerId: string }, optional?: Record<string, never>,
  ): ImageGenerationCredential | null;
  generateImage(
    required: { model: string; prompt: string; providerId: string; credentials: ImageGenerationCredential; allowStubFallback: boolean },
    optional: { signal: AbortSignal },
  ): Promise<GeneratedImageBytes>;
}
