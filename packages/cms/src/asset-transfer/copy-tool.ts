import { basename, matchesGlob } from "node:path";
import { ToolInputError, buildDomainRegistrations, defineTool, indexCatalogById, requireInputRecord, requireString, withSchemaOnRejection, type AgentToolDefinition, type HumanConfirmer, type ToolContributor, type ToolExecutionContext, type ToolExecutionOptions, type ToolHandler, type ToolRegistration , type AgentToolSideEffect } from "@jini-ai/core";
import type { AssistantSurfaceDeps, HumanConfirmSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { HumanConfirmSpec } from "@jini-ai/core/contracts/site/human-confirm";
import type { AssetFile, AssetSourceSchema, AssetTheme, OverwritePolicy, PreparedAssetBatch, PreparedAssets } from "@jini-ai/core/contracts/site/asset-transfer-tool-ports";
import { toolMetadata } from "@jini-ai/core/tool-metadata/files-copy";
import type { DocumentArchiveReaderPort } from "../media/document-ingress.js";
import { prepareAssetWrites, requireAssetDestination, writeAssetFiles, type AssetDestinationDeps } from "./asset-destinations.js";

export type AssetApprovalToolHandler = <TPrepared>(
  required: {
    surfaces: HumanConfirmSurfaceDeps;
    prepare: (required: { ctx: ToolExecutionContext }, optional: ToolExecutionOptions) => Promise<TPrepared>;
    describe: (required: { ctx: ToolExecutionContext; prepared: TPrepared }) => HumanConfirmSpec | Promise<HumanConfirmSpec>;
    run: (required: { ctx: ToolExecutionContext; prepared: TPrepared; confirmer: HumanConfirmer; choice?: string }, optional: ToolExecutionOptions) => Promise<unknown>;
  },
  optional?: { flag?: string; batch?: boolean; ask?: (required: { prepared: TPrepared }) => boolean },
) => ToolHandler;

export interface AssetBatchApproval {
  approvalToolHandler: AssetApprovalToolHandler;
  describeWriteBatch(required: { batch: PreparedAssetBatch<Buffer>; toolId: string }, optional?: Record<string, never>): HumanConfirmSpec;
}

export interface FilesCopyToolDeps<Theme extends AssetTheme> {
  destination: AssetDestinationDeps<Theme>;
  mediaVideoMaxBytes: number;
  readonly refuseUnexpectedKeys: (input: Record<string, unknown>, allowed: readonly string[]) => void;
  source: {
    /** Resolve an opaque host grant to its single output. No caller-selected path is passed. */
    generated?(required: { runId: string; claim: string; maxBytes: number }): Promise<{
      runId: string; claim: string; filename: string; bytes: Buffer;
    } | null>;
    readAsset(required: { ctx: ToolExecutionContext; input: unknown; maxBytes: number }, optional?: Record<string, never>): Promise<AssetFile<Buffer>>;
    resolveFolder(required: { ctx: ToolExecutionContext; source: Record<string, unknown> }, optional?: Record<string, never>): Promise<{ rootPath: string; relativePath: string }>;
    list(required: { rootPath: string; relativePath: string }, optional?: Record<string, never>): { files: readonly string[]; truncated: boolean };
    readFile(required: { rootPath: string; relativePath: string; maxBytes: number }, optional?: Record<string, never>): Promise<Buffer>;
    fetchUrl(required: { url: string; media: boolean; maxBytes: number }, optional?: Record<string, never>): Promise<{ bytes: Uint8Array; url: URL }>;
  };
  documentArchiveReader: DocumentArchiveReaderPort;
  documents: {
    maxBytes: number;
    validate(required: { filename: string; bytes: Uint8Array }, optional: { archiveReader: DocumentArchiveReaderPort }): Promise<unknown>;
  };
  isFsShapeRejection(required: { error: unknown }, optional?: Record<string, never>): boolean;
  isDocumentShapeRejection(required: { error: unknown }, optional?: Record<string, never>): boolean;
  isThemeShapeRejection(required: { error: unknown }, optional?: Record<string, never>): boolean;
  isImportShapeRejection(required: { error: unknown }, optional?: Record<string, never>): boolean;
}

// maxFileBytes equals the theme owner's 10 MB import cap (THEME_IMPORT_MAX_BYTES); the catalog is
// built at module load, before any host port exists, so the value is stated here and the copy-tool
// test pins it equal to the theme cap instead of importing the theme feature.
export const FILES_COPY_LIMITS = { maxFiles: 50, maxFileBytes: 10_000_000, maxTotalBytes: 25 * 1024 * 1024 } as const;
export function buildFilesCopyAgentToolCatalog(
  { sourceSchema, fsReadPermission }: { sourceSchema: AssetSourceSchema; fsReadPermission: string },
  _optional: Record<string, never> = {},
): AgentToolDefinition[] {
  return [defineTool({
    name: "files_copy",
    purpose: "Copy files into a site, theme, media library, or private document library.",
    description: [
      "Copy files into a site, theme, media library, or private document library.",
      "Use when: You want to move copies of existing site or local assets, import images or fonts by URL, or save documents to the private library.",
      "Don't use when: You want to create files in the folder the user picked. Use fs_write_files.",
      "Arguments: Specify source paths and a destination. Use glob for files under a folder, with patterns relative to that folder. Site and theme copies preserve folder structure. Use overwrite to keep, replace, or rename conflicts. The media and private libraries create new entries. URLs support image and font imports. To save newly written text, use library_save_attachment.",
      "Returns: Written or skipped paths, private document records, media URLs, or the theme import result.",
      "Side effects: Writes to the chosen destination using its existing permissions. Site files need batch approval. Private documents stay in the assistant's library and folder paths become filenames.",
      `Fails when: A source looks like a secret, crosses the allowed folder, uses a symbolic link, has an incomplete directory listing, or exceeds the limits. Up to ${FILES_COPY_LIMITS.maxFiles} files, ${FILES_COPY_LIMITS.maxFileBytes} bytes per asset, and ${FILES_COPY_LIMITS.maxTotalBytes} bytes total. The private library allows up to 50 MiB per file and batch, site writes allow 2 MiB per file and 10 MiB per batch, and a single video copied into Media can use the host's video limit.`,
    ].join("\n"),
    sideEffects: "mutates-durable-state",
    authorization: { permission: fsReadPermission },
    inputExample: { sources: [{ root: "url", url: "https://example.com/image.png" }], destination: { kind: "media" } },
    inputSchema: { type: "object", additionalProperties: false, required: ["sources", "destination"], properties: {
      sources: { type: "array", minItems: 1, maxItems: FILES_COPY_LIMITS.maxFiles, description: "Files or folders to copy.", items: {
        type: "object", additionalProperties: false, required: ["root"], description: "One source for files.",
        properties: {
          ...sourceSchema.properties,
          root: { type: "string", enum: [...sourceSchema.properties.root.enum, "url", "generated"], description: "Approved folder, URL or generated output." },
          claim: { type: "string", minLength: 1, description: "Host claim for a single generated file from this run. Use with root generated alone." },
          url: { type: "string", minLength: 1, description: "URL of an image or font when root is url." },
          glob: { type: "string", minLength: 1, maxLength: 256, description: "Optional file pattern relative to the source folder." },
        },
      } },
      destination: { type: "object", additionalProperties: false, required: ["kind"], description: "Where to copy the files.", properties: {
        kind: { type: "string", enum: ["site", "theme", "media", "library"], description: "Copy into site files, a theme, public media, or the private document library." },
        path: { type: "string", minLength: 1, description: "Relative folder at a site or theme destination." },
        themeId: { type: "string", minLength: 1, description: "The target theme id for a theme destination." },
      } },
      overwrite: { type: "string", enum: ["skip", "overwrite", "rename"], description: "How to handle an existing site or theme path. Defaults to skip." },
    } },
  })];
}
export const filesCopyDerivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map<string, AgentToolSideEffect>([["files_copy", "mutates-durable-state"]]);
const callerError = <Theme extends AssetTheme>({ error, deps }: { error: unknown; deps: FilesCopyToolDeps<Theme> }, _optional = {}) => {
  return deps.isFsShapeRejection({ error }) || deps.isDocumentShapeRejection({ error }) || deps.isThemeShapeRejection({ error }) || deps.isImportShapeRejection({ error });
};

/** URL sources reuse fetchImage and its safe egress port, with the existing theme font sniffer. */
async function readUrl<Theme extends AssetTheme>({ deps, source, media, maxBytes }: { deps: FilesCopyToolDeps<Theme>; source: Record<string, unknown>; media: boolean; maxBytes: number }): Promise<AssetFile<Buffer>> {
  if (source.glob !== undefined) throw new ToolInputError({ message: "URL sources do not accept glob" });
  const url = requireString({ input: source, key: "url" });
  const fetched = await deps.source.fetchUrl({ url, media, maxBytes }, {});
  return { bytes: Buffer.from(fetched.bytes), path: source.path === undefined ? basename(fetched.url.pathname) : requireString({ input: source, key: "path" }), sourceUrl: fetched.url.href };
}

/** Validate the native glob input separately from filesystem I/O. */
function requireGlob({ glob, root }: { glob: unknown; root: unknown }): string {
  if (typeof glob !== "string" || !glob || glob.length > 256 || root === "media") throw new ToolInputError({ message: "glob must be 1..256 characters and target a filesystem folder" });
  return glob;
}

/** Expand folders through the existing bounded listing. A truncated listing cannot imply completeness.
 * The listing skips symlinks; each entry is re-walked on read because it may have changed since. */
async function readLocal<Theme extends AssetTheme>({ deps, ctx, source, maxBytes }: { deps: FilesCopyToolDeps<Theme>; ctx: ToolExecutionContext; source: Record<string, unknown>; maxBytes: number }, _options = {}): Promise<AssetFile<Buffer>[]> {
  const { glob, ...input } = source;
  if (glob === undefined) {
    const file = await deps.source.readAsset({ ctx, input, maxBytes }, {});
    return [{ ...file, path: basename(file.path) }];
  }
  const pattern = requireGlob({ glob, root: source.root });
  const { rootPath, relativePath: folder } = await deps.source.resolveFolder({ ctx, source: input }, {});
  const listing = deps.source.list({ rootPath, relativePath: folder }, {});
  const paths = listing.files.filter((path) => matchesGlob(path, pattern));
  if (listing.truncated || paths.length > FILES_COPY_LIMITS.maxFiles) throw new ToolInputError({ message: "Folder glob exceeds the file-count/traversal cap; narrow the folder or glob" });
  const files: AssetFile<Buffer>[] = [];
  let total = 0;
  for (const path of paths) {
    const bytes = await deps.source.readFile({ rootPath, relativePath: folder === "." ? path : `${folder}/${path}`, maxBytes }, {});
    total += bytes.length;
    // A Library batch must admit one document at its allowed per-file maximum.
    if (total > Math.max(FILES_COPY_LIMITS.maxTotalBytes, maxBytes)) throw new ToolInputError({ message: "Folder glob exceeds the total byte cap" });
    files.push({ path, bytes });
  }
  return files;
}

/** Authorize, stage and validate the complete aggregate before any card or write.
 * @throws Input/root/permission errors. @complexity O(total bytes + bounded folder entries). */
async function prepare<Theme extends AssetTheme>({ deps, ctx }: { deps: FilesCopyToolDeps<Theme>; ctx: ToolExecutionContext }, _options = {}): Promise<PreparedAssets<Buffer>> {
  const input = requireInputRecord({ input: ctx.input });
  deps.refuseUnexpectedKeys(input, ["sources", "destination", "overwrite"]);
  if (!Array.isArray(input.sources) || !input.sources.length || input.sources.length > FILES_COPY_LIMITS.maxFiles) throw new ToolInputError({ message: "sources must list 1..50 entries" });
  const { destination, prefix } = await requireCopyDestination({ deps, ctx, input: input.destination });
  const maxFileBytes = destination.kind === "library" ? deps.documents.maxBytes : destination.kind === "media" && input.sources.length === 1 ? deps.mediaVideoMaxBytes : FILES_COPY_LIMITS.maxFileBytes;
  const policy = readOverwritePolicy({ overwrite: input.overwrite });
  const files: AssetFile<Buffer>[] = [];
  for (const raw of input.sources) {
    const group = await readGroup({ deps, ctx, raw, kind: destination.kind, maxFileBytes });
    appendFiles({ files, group, prefix, maxFileBytes });
  }
  return prepareAssetWrites({ deps: deps.destination, destination, files: destination.kind === "library" ? await prepareLibraryFiles({ deps, files }) : files, policy });
}

function readOverwritePolicy({ overwrite }: { overwrite: unknown }): OverwritePolicy {
  const policy = overwrite ?? "skip";
  if (policy === "skip" || policy === "overwrite" || policy === "rename") return policy;
  throw new ToolInputError({ message: "overwrite must be skip, overwrite or rename" });
}

/** Preflight every document before saving any; Jini owns type/signature/archive and size guards.
 * Library has no directories; display filenames are flattened, and ingress rejects invalid names.
 * @throws MediaValidationError (the existing shape-rejection path). @complexity O(total bytes), bounded. */
async function prepareLibraryFiles<Theme extends AssetTheme>({ deps, files }: { deps: FilesCopyToolDeps<Theme>; files: AssetFile<Buffer>[] }, _options = {}): Promise<AssetFile<Buffer>[]> {
  const documents = files.map(file => ({ ...file, path: basename(file.path) }));
  for (const file of documents) await deps.documents.validate({ filename: file.path, bytes: file.bytes }, { archiveReader: deps.documentArchiveReader });
  return documents;
}

/** Authorized destination plus its folder prefix (theme default 'assets'); never the picked folder. */
async function requireCopyDestination<Theme extends AssetTheme>({ deps, ctx, input }: { deps: FilesCopyToolDeps<Theme>; ctx: ToolExecutionContext; input: unknown }, _options = {}) {
  const raw = requireInputRecord({ input });
  if (raw.kind === "picked") throw new ToolInputError({ message: "Use fs_write_files to write to the picked folder" });
  const destination = await requireAssetDestination({ deps: deps.destination, ctx, input: raw });
  if ((destination.kind === "media" || destination.kind === "library") && raw.path !== undefined) throw new ToolInputError({ message: "Media and Library destinations do not have folders; omit destination.path" });
  const defaultPrefix = destination.kind === "theme" ? "assets" : "";
  const prefix = raw.path === undefined ? defaultPrefix : requireString({ input: raw, key: "path" });
  return { destination, prefix };
}

function requireGeneratedFilename(filename: string): void {
  if (!filename || /[\\/]/u.test(filename) || filename === "." || filename === "..") {
    throw new ToolInputError({ message: "Expected a generated filename" });
  }
}

async function generatedFile<Theme extends AssetTheme>({ deps, source, runId, maxBytes }: {
  deps: FilesCopyToolDeps<Theme>; source: Record<string, unknown>; runId: string; maxBytes: number;
}): Promise<AssetFile<Buffer>> {
  const { claim } = source;
  if (typeof claim !== "string" || !claim.trim() || Object.keys(source).length !== 2) {
    throw new ToolInputError({ message: "Generated sources require only root and claim" });
  }
  const file = await deps.source.generated?.({ runId, claim, maxBytes });
  if (!file || file.runId !== runId || file.claim !== claim) {
    throw new ToolInputError({ message: "Generated output is unavailable for this run" });
  }
  requireGeneratedFilename(file.filename);
  return { path: file.filename, bytes: Buffer.from(file.bytes) };
}

/** Select a source adapter after rejecting contradictory URL fields. */
async function readGroup<Theme extends AssetTheme>({ deps, ctx, raw, kind, maxFileBytes }: { deps: FilesCopyToolDeps<Theme>; ctx: ToolExecutionContext; raw: unknown; kind: PreparedAssets<Buffer>['destination']['kind']; maxFileBytes: number }, _options = {}): Promise<AssetFile<Buffer>[]> {
  const source = requireInputRecord({ input: raw });
  const files = source.root === "generated"
    ? [await generatedFile({ deps, runId: ctx.run.id, source, maxBytes: maxFileBytes })]
    : await readExistingSource({ deps, ctx, source, kind, maxFileBytes });
  if (kind === "media") requireMediaCopySizes({ deps, files });
  return files;
}

async function readExistingSource<Theme extends AssetTheme>({ deps, ctx, source, kind, maxFileBytes }: {
  deps: FilesCopyToolDeps<Theme>; ctx: ToolExecutionContext; source: Record<string, unknown>;
  kind: PreparedAssets<Buffer>['destination']['kind']; maxFileBytes: number;
}): Promise<AssetFile<Buffer>[]> {
  deps.refuseUnexpectedKeys(source, ["root", "path", "url", "themeId", "glob"]);
  if (source.root !== "url" && source.url !== undefined) throw new ToolInputError({ message: "url is only valid for root url" });
  if (source.root === "url" && kind === "library") throw new ToolInputError({ message: "Library copies need an allowed picked/site/theme file source, not an image URL" });
  const readLimit = kind === "media" && source.glob !== undefined ? FILES_COPY_LIMITS.maxFileBytes : maxFileBytes;
  return source.root === "url"
    ? [await readUrl({ deps, source, media: kind === "media", maxBytes: maxFileBytes })]
    : await readLocal({ deps, ctx, source, maxBytes: readLimit });
}

/** Media can exceed the ordinary per-file cap only if its validated type is video. */
function requireMediaCopySizes<Theme extends AssetTheme>({ deps, files }: { deps: FilesCopyToolDeps<Theme>; files: AssetFile<Buffer>[] }): void {
  if (files.some(file => file.bytes.length > FILES_COPY_LIMITS.maxFileBytes && !deps.destination.media.validateBytes({ source: file.path, bytes: file.bytes, bytesTruncated: false }, {}).startsWith("video/"))) {
    throw new ToolInputError({ message: "Copy exceeds the byte cap for non-video assets" });
  }
}

/** Aggregate caps count all sources together; failure occurs before destination persistence. */
function appendFiles({ files, group, prefix, maxFileBytes }: {
  files: AssetFile<Buffer>[];
  group: AssetFile<Buffer>[];
  prefix: string;
  maxFileBytes: number;
}, _optional: Record<string, never> = {}): void {
  for (const file of group) files.push({ ...file, path: prefix ? `${prefix}/${file.path}` : file.path });
  const total = files.reduce((sum, file) => sum + file.bytes.length, 0);
  // Retain other destinations' aggregate cap while admitting one maximum-size Library document.
  if (files.length > FILES_COPY_LIMITS.maxFiles || total > Math.max(FILES_COPY_LIMITS.maxTotalBytes, maxFileBytes) || group.some((file) => file.bytes.length > maxFileBytes)) throw new ToolInputError({ message: "Copy exceeds file-count or byte caps; split the selection" });
}

/** Register one generic copy tool; site writes reuse the existing approval exchange.
 * @returns One registration. @complexity O(1). @example buildFilesCopyRegistrations(deps, surfaces); */
export function buildFilesCopyRegistrations<Theme extends AssetTheme>(
  { deps, surfaces, catalog, approval }: { deps: FilesCopyToolDeps<Theme>; surfaces: HumanConfirmSurfaceDeps; catalog: readonly AgentToolDefinition[]; approval: AssetBatchApproval },
  _optional: Record<string, never> = {},
): ToolRegistration[] {
  const byId = indexCatalogById({ catalog });
  const handler = approval.approvalToolHandler<PreparedAssets<Buffer>>({ surfaces,
    prepare: ({ ctx }) => withSchemaOnRejection({ toolId: "files_copy", catalog: byId, isShapeRejection: ({ error }) => callerError({ error, deps }), fn: () => prepare({ deps, ctx }) }),
    describe: ({ prepared }) => approval.describeWriteBatch({ batch: prepared.batch ?? { folder: "", writes: [] }, toolId: "files_copy" }, {}),
    run: async ({ ctx, prepared }) => {
      if (!prepared.files.length) return { applied: false, written: [], skipped: prepared.skipped };
      const result = await writeAssetFiles({ deps: deps.destination, ctx, prepared });
      return { applied: !("failed" in result), ...result };
    },
  }, { flag: "applied", ask: ({ prepared }) => prepared.batch !== undefined });
  return buildDomainRegistrations({ metadata: toolMetadata, domain: "files-copy", catalogModule: "@jini-ai/cms/asset-transfer/copy-tool", catalog: byId, handlers: { files_copy: handler }, derivedRisk: filesCopyDerivedRisk });
}

/** Composition contribution; its own key preserves the existing fs-files catalog. */
export function contributeFilesCopyTools<D, Theme extends AssetTheme>(
  { catalog, approval, bindDeps }: { catalog: readonly AgentToolDefinition[]; approval: AssetBatchApproval; bindDeps: (required: { deps: D }, optional?: Record<string, never>) => FilesCopyToolDeps<Theme> },
  _optional: Record<string, never> = {},
): ToolContributor<D, AssistantSurfaceDeps> {
  return { domain: "files-copy", build: (deps, surfaces) => buildFilesCopyRegistrations({ deps: bindDeps({ deps }, {}), surfaces, catalog, approval }), risk: filesCopyDerivedRisk };
}
