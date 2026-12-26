import { arg, defineTool, createApprovalHandler, ToolInputError, type ApprovalAnswer, type ToolExecutionContext,
  type ToolExecutionOptions, type ToolPolicy, type ToolRegistration } from '@jini-ai/core';
import type { HumanConfirmSpec } from '@jini-ai/core/contracts/site/human-confirm';
import type { StagedMediaFile } from '@jini-ai/core/contracts/site/cms-media';
import type { HttpRequest } from '@jini-ai/core/primitives';
import { mediaFileExtension } from '../file-extension.js';

export type DownloadSource = { kind: 'url'; url: string } | { kind: 'browser'; downloadId: string } | { kind: 'blob'; blobId: string };
type LocalSource = Exclude<DownloadSource, { kind: 'url' }>;
export type DownloadTarget = { kind: 'library'; destinationId: string; folderId?: string | null } |
  { kind: 'folder'; destinationId: string; relativePath?: string };
export interface DownloadReceipt {
  readonly id: string;
  readonly name: string;
  readonly mime: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly destinationId: string;
  readonly itemId?: string;
  readonly relativePath?: string;
}
interface Destination { id: string; label: string; kind: DownloadTarget['kind'] }
interface SourceInfo { identity: string; label: string; name?: string; bytes?: number }
interface StagedInput { staged: StagedMediaFile; name: string; source: SourceInfo; signal: AbortSignal; mime: string }
interface DownloadSink {
  readonly contentScan?: (input: StagedInput) => Promise<void>;
}
interface LibrarySink extends DownloadSink {
  /** Consume the staged bytes before returning. Enforce folder grants and scope inside the commit.
   * Any hash deduplication must be scoped and must not record deletion of an existing item as undo. */
  accept(input: StagedInput & { folderId?: string | null; operationId: string }): Promise<{ itemId: string; name?: string }>;
}
interface FolderSink extends DownloadSink {
  /** The host must anchor resolution in its approved directory at publication, reject symlink
   * traversal, and publish a complete file with create-if-absent. A plain rename is not sufficient. */
  publish(input: StagedInput & { relativePath: string; operationId: string }): Promise<{ status: 'exists' } | { status: 'saved'; id: string }>;
}
type ResolvedTarget = { id: string; revision: string; label: string; allowedMime: readonly string[]; maxBytes: number } &
  ({ kind: 'library' } & LibrarySink | { kind: 'folder' } & FolderSink);
type Owner = { scope: string; principalId: string };
type ReadSource = Owner & { source: LocalSource };
export interface DownloadBindings {
  readonly policy: ToolPolicy;
  /** Bind the same human confirmation exchange used by other risky mutations. */
  readonly confirm: (input: { ctx: ToolExecutionContext; spec: HumanConfirmSpec }, options?: ToolExecutionOptions) => Promise<ApprovalAnswer>;
  readonly listDestinations: (input: Owner) => Promise<readonly Destination[]>;
  readonly getReceipt: (input: Owner & { id: string }) => Promise<DownloadReceipt | null>;
  /** Target revision changes with its binding, folder grant, limits or MIME policy. */
  readonly resolveTarget: (input: Owner & { target: DownloadTarget }) => Promise<ResolvedTarget | null>;
  /** Read only metadata, not the body, before confirmation. */
  readonly inspectSource: (input: ReadSource) => Promise<SourceInfo | null>;
  /** Open the approved immutable capture/blob or refuse if it was replaced. Never initiate an
   * unrelated browser download. The adapter owns any temporary browser capture it produces. */
  readonly withSource: <T>(input: ReadSource & { identity: string; signal: AbortSignal;
    consume: (chunks: AsyncIterable<Uint8Array>) => Promise<T> }) => Promise<T>;
  /** URL sources are absent when a host has no pinned, guarded outbound client. */
  readonly http?: {
    withBody<T>(input: { request: HttpRequest; consume: (response: {
      status: number; body: AsyncIterable<Uint8Array>; signal: AbortSignal | undefined;
    }) => Promise<T> }): Promise<T>;
  };
  readonly stage: <T>(input: { chunks: AsyncIterable<Uint8Array>; maxBytes: number; onProgress?: (progress: { bytes: number }) => void;
    consume: (staged: StagedMediaFile) => Promise<T> }, options?: { signal?: AbortSignal }) => Promise<T>;
  readonly onProgress?: (input: { scope: string; bytes: number; operationId: string }) => void;
  readonly onSaved?: (input: { scope: string; receipt: DownloadReceipt }) => Promise<void> | void;
  /** Host diagnostic callback. Treat the error as private and redact it before display or logging. */
  readonly onRefreshError?: (input: { error: unknown }) => void | Promise<void>;
}

function invalid(message: string): never { throw new ToolInputError({ message }); }
function record(raw: unknown, field: string): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid(`${field} must be an object.`);
  return raw as Record<string, unknown>;
}
function text(value: unknown, field: string, max = 8192): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) return invalid(`${field} must be text from 1 to ${max} characters.`);
  return value;
}
const MAX_PATH_SEGMENT_LENGTH = 200;

function segment(value: string): string {
  if (!value || value !== value.trim() || value.length > MAX_PATH_SEGMENT_LENGTH || value.startsWith('.')
    || /[\\/:*?"<>|\x00-\x1f]|[. ]$/u.test(value) || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/iu.test(value)) {
    return invalid('Use a safe relative path and file name.');
  }
  return value;
}
function decodeTarget(value: unknown): DownloadTarget {
  const target = record(value, 'target');
  const destinationId = text(target.destinationId, 'target.destinationId');
  if (target.kind === 'library') return { kind: 'library', destinationId,
    ...(target.folderId === undefined ? {} : { folderId: target.folderId === null ? null : text(target.folderId, 'target.folderId') }) };
  if (target.kind === 'folder') return { kind: 'folder', destinationId,
    ...(target.relativePath === undefined ? {} : { relativePath: text(target.relativePath, 'target.relativePath').split('/').map(segment).join('/') }) };
  return invalid('Set target.kind to folder or library.');
}
function decodeSource(value: unknown): DownloadSource {
  const source = record(value, 'source');
  if (source.kind === 'browser') return { kind: 'browser', downloadId: text(source.downloadId, 'source.downloadId') };
  if (source.kind === 'blob') return { kind: 'blob', blobId: text(source.blobId, 'source.blobId') };
  if (source.kind === 'url') {
    const url = URL.parse(text(source.url, 'source.url'));
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return invalid('Use an HTTP(S) URL without embedded credentials for source.url.');
    url.hash = '';
    return { kind: 'url', url: url.href };
  }
  return invalid('Set source.kind to url, browser, or blob.');
}
function urlInfo(url: string): SourceInfo {
  const { origin, pathname } = new URL(url);
  return { identity: url, label: origin + pathname, name: pathname.split('/').at(-1) || 'download' };
}
function suffixed(name: string, ordinal: number): string {
  if (ordinal === 1) return name;
  const dot = name.lastIndexOf('.');
  const baseEnd = dot > 0 ? dot : name.length;
  const tail = ` (${ordinal})${name.slice(baseEnd)}`;
  const base = name.slice(0, Math.min(baseEnd, MAX_PATH_SEGMENT_LENGTH - tail.length))
    .replace(/[\uD800-\uDBFF]$/u, '').trimEnd();
  return base + tail;
}
type DownloadExtensions = ReadonlyMap<string, readonly string[]>;

function createDownloadExtensions(): DownloadExtensions {
  return new Map([
    ['image/jpeg', ['jpg', 'jpeg']], ['text/html', ['html', 'htm']], ['text/plain', ['txt']],
    ['application/json', ['json']], ['application/zip', ['zip']], ['application/gzip', ['gz']],
    ['application/x-tar', ['tar']], ['application/x-7z-compressed', ['7z']], ['application/vnd.rar', ['rar']],
    ['font/woff', ['woff']], ['font/woff2', ['woff2']], ['font/ttf', ['ttf']], ['font/otf', ['otf']],
  ]);
}

function allowedDownloadMime(rule: string, mime: string): boolean {
  if (rule === mime) return true;
  if (mime === 'image/svg+xml') return false;
  return /^(?:image|video|audio|font)\/\*$/u.test(rule) && mime.startsWith(rule.slice(0, -1));
}

function validateStagedDownload({ staged, destination, name, mime }: StagedInput & { destination: ResolvedTarget }, aliases: DownloadExtensions): void {
  if (!staged.byteLength || staged.byteLength > destination.maxBytes) return invalid('Download exceeds its size limit or is empty.');
  if (!destination.allowedMime.some(rule => allowedDownloadMime(rule, mime))) {
    return invalid('The download MIME type is not allowed at this destination.');
  }
  validateDownloadExtension(name, mime, aliases);
}

function validateDownloadExtension(name: string, mime: string, aliases: DownloadExtensions): void {
  const canonical = mediaFileExtension({ contentType: mime });
  const extensions = aliases.get(mime) ?? (canonical !== 'bin' || mime === 'application/octet-stream' ? [canonical] : []);
  const suffix = /\.([^.]+)$/u.exec(name)?.[1]?.toLowerCase();
  if (!extensions.length) return invalid(`No file extension is supported for the detected type ${mime}.`);
  if (!suffix || !extensions.includes(suffix)) return invalid(`The file name extension must be ${extensions.map(ext => '.' + ext).join(' or ')} for ${mime}.`);
}

async function publishFolder(input: StagedInput & { destination: FolderSink; target: Extract<DownloadTarget, { kind: 'folder' }>;
  operationId: string }): Promise<Pick<DownloadReceipt, 'id' | 'name' | 'relativePath'>> {
  const { name, signal, destination, target } = input;
  for (let ordinal = 1; ordinal <= 100; ordinal++) {
    signal.throwIfAborted();
    const chosen = segment(suffixed(name, ordinal));
    const relativePath = target.relativePath ? `${target.relativePath}/${chosen}` : chosen;
    const result = await destination.publish({ ...input, name: chosen, relativePath });
    if (result.status === 'saved') return { id: result.id, name: chosen, relativePath };
  }
  return invalid('No unused file name was found.');
}

async function persist(input: StagedInput & { destination: ResolvedTarget; target: DownloadTarget; operationId: string }, aliases: DownloadExtensions): Promise<DownloadReceipt> {
  const { staged, destination, target, name, mime, signal } = input;
  signal.throwIfAborted();
  validateStagedDownload(input, aliases);
  await destination.contentScan?.(input);
  signal.throwIfAborted();
  const base = { name, mime, bytes: staged.byteLength, sha256: staged.sha256, destinationId: destination.id };
  if (target.kind === 'library' && destination.kind === 'library') {
    const saved = await destination.accept({ ...input, ...(target.folderId !== undefined ? { folderId: target.folderId } : {}) });
    return { ...base, id: saved.itemId, itemId: saved.itemId, name: saved.name ?? name };
  }
  if (target.kind !== 'folder' || destination.kind !== 'folder') return invalid('Download destination changed.');
  return { ...base, ...await publishFolder({ ...input, target, destination }) };
}
const SAVE_ID = 'download.save';

const DESTINATIONS_DESCRIPTOR = defineTool({
  id: 'download.destinations',
  purpose: 'List the allowed places to save a download.',
  description: `List the allowed places to save a download.
Use when: You need to find a folder or a library that can receive a downloaded file.
Don't use when: You have chosen a destination and want to save the file. Use download.save.
Arguments: This reads the destinations available to you. It takes no arguments.
Returns: Read the destination identifiers, labels, and types.
Side effects: Reads available destinations without writing any files.
Fails when: The host cannot list the destinations for your session.`,
  readOnly: true,
  sideEffects: 'none',
  inputExample: {},
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  metadata: {
    title: 'List allowed download destinations',
    search: {
      keywords: 'download destinations allowed locations save folder library path available approved storage',
      queries: [
        'Where am I allowed to save this download?',
        'List the folders that can receive browser downloads.',
        'Which private library destinations are available for downloaded files?',
      ],
    },
  },
});

const RECEIPT_DESCRIPTOR = defineTool({
  id: 'download.get',
  purpose: 'Read the save receipt for one downloaded file.',
  description: `Read the save receipt for one downloaded file.
Use when: You need to verify where an earlier download was saved or see its metadata.
Don't use when: You need to save the file for the first time. Use download.save.
Arguments: Get the receipt id from download.save.
Returns: Read the saved file’s name, destination, and file information when available.
Side effects: Reads the receipt without opening or changing the file.
Fails when: The id is invalid or the receipt is unavailable to you.`,
  readOnly: true,
  sideEffects: 'none',
  inputExample: { id: 'example-receipt' },
  usageNotes: 'Use the receipt ID returned by download.save.',
  inputSchema: arg.object({ description: 'One download receipt id.', properties: {
    id: arg.string({ description: 'The receipt id from download.save.' }, { minLength: 1 }),
  } }),
  metadata: {
    title: 'Read a download receipt',
    search: {
      keywords: 'download receipt saved file verify where destination location inspect metadata result',
      queries: [
        'Where did that downloaded file end up?',
        'Look up the receipt for my previous download.',
        'Show the saved file name and destination from this download receipt.',
      ],
    },
  },
});

const SAVE_DESCRIPTOR = defineTool({
  id: SAVE_ID,
  purpose: 'Save a download to an allowed folder or library after confirmation.',
  description: `Save a download to an allowed folder or library after confirmation.
Use when: You want to keep a captured browser download, a file at a URL, or a file staged by the host.
Don't use when: You only need to check where you can save a file. Use download.destinations.
Arguments: Use a captured download id from the current session, the complete URL, or a provided file id. Choose a destination from download.destinations.
Returns: Read the receipt id, name, and destination after a save. A declined request returns saved false and a reason.
Side effects: Shows the source and destination for approval, then saves a file if approved.
Fails when: The source or destination is unavailable or changes after approval, the format or size is refused, or the file name is unsafe.`,
  readOnly: false,
  sideEffects: 'mutates-durable-state',
  inputExample: { source: { kind: 'browser', downloadId: 'example-capture' }, target: { kind: 'library', destinationId: 'example-library' } },
  usageNotes: 'Use a browser capture ID from the current session and a destination ID from download.destinations.',
  inputSchema: { type: 'object', required: ['source', 'target'], additionalProperties: false, properties: {
    name: arg.string({ description: 'An optional filename for the saved copy.' }, { minLength: 1 }),
    source: { type: 'object', required: ['kind'], additionalProperties: false, description: 'The file to save.', properties: {
      kind: arg.enum({ values: ['url', 'browser', 'blob'], description: 'Use url for a remote file, browser for a captured download, or blob for a file provided by the host.' }),
      url: arg.string({ description: 'The URL to fetch when kind is url.' }, { minLength: 1 }),
      downloadId: arg.string({ description: 'The browser download id from this session.' }, { minLength: 1 }),
      blobId: arg.string({ description: 'The staged file id supplied by the host.' }, { minLength: 1 }),
    } },
    target: { type: 'object', required: ['kind', 'destinationId'], additionalProperties: false, description: 'The selected place to save the file.', properties: {
      kind: arg.enum({ values: ['folder', 'library'], description: 'Save to a folder or a private library.' }),
      destinationId: arg.string({ description: 'Destination id returned by download.destinations.' }, { minLength: 1 }),
      relativePath: arg.string({ description: 'An optional path inside a folder destination.' }, { minLength: 1 }),
      folderId: { description: 'An optional folder id inside a library destination. Null selects its root.',
        anyOf: [arg.string({ description: 'An existing library folder id.' }, { minLength: 1 }), { type: 'null' }] },
    } },
  } },
  metadata: {
    title: 'Save a downloaded file',
    search: {
      keywords: 'save download browser capture URL file staged folder library store keep confirm',
      queries: [
        'Save the file I just downloaded in the browser.',
        'Keep this remote file in my approved downloads folder.',
        'Store this browser download in the private Library.',
      ],
    },
  },
});

function owner({ principal }: ToolExecutionContext): Owner {
  return { scope: principal.id, principalId: principal.id };
}

async function requireDownloadDestination(ports: DownloadBindings, authorization: Owner, target: DownloadTarget): Promise<ResolvedTarget> {
  const destination = await ports.resolveTarget({ ...authorization, target });
  if (!destination || destination.id !== target.destinationId || destination.kind !== target.kind
    || !Number.isSafeInteger(destination.maxBytes) || destination.maxBytes < 1) return invalid('Download destination is unavailable.');
  return destination;
}

async function prepareDownload(ports: DownloadBindings, ctx: ToolExecutionContext) {
  const authorization = owner(ctx);
  const input = record(ctx.input, 'Download input');
  const source = Object.freeze(decodeSource(input.source));
  const target = Object.freeze(decodeTarget(input.target));
  if (source.kind === 'url' && !ports.http) return invalid('This host does not allow URL downloads.');
  const destination = await requireDownloadDestination(ports, authorization, target);
  const info = source.kind === 'url' ? urlInfo(source.url) : await ports.inspectSource({ ...authorization, source });
  if (!info) return invalid('Download source is unavailable.');
  if (info.bytes !== undefined && info.bytes > destination.maxBytes) return invalid('Download exceeds the destination size limit.');
  return { authorization, source, target, info: { ...info }, destination: {
    id: destination.id, revision: destination.revision, label: destination.label, maxBytes: destination.maxBytes,
  }, name: segment(text(input.name ?? info.name ?? 'download', 'name', MAX_PATH_SEGMENT_LENGTH)) };
}

type PreparedDownload = Awaited<ReturnType<typeof prepareDownload>>;

async function reauthorizeDownload(ports: DownloadBindings, ctx: ToolExecutionContext, prepared: PreparedDownload): Promise<ResolvedTarget> {
  const { authorization, target } = prepared;
  const decision = await ports.policy.authorize({ input: ctx.input, principal: ctx.principal, run: ctx.run, tool: SAVE_DESCRIPTOR });
  if (decision !== 'allow') return invalid('Permission to save this download changed.');
  const destination = await ports.resolveTarget({ ...authorization, target });
  if (!destination || destination.id !== prepared.destination.id || destination.kind !== target.kind
    || destination.revision !== prepared.destination.revision || destination.maxBytes !== prepared.destination.maxBytes) {
    return invalid('Download destination changed after approval.');
  }
  return destination;
}

async function saveDownload(ports: DownloadBindings, ctx: ToolExecutionContext, prepared: PreparedDownload, aliases: DownloadExtensions): Promise<DownloadReceipt> {
  const { authorization, target, source, info, name } = prepared;
  const destination = await reauthorizeDownload(ports, ctx, prepared);
  const operationId = ctx.operationId ?? ctx.executionId;
  const consume = (chunks: AsyncIterable<Uint8Array>, signal = ctx.signal) => ports.stage({
    chunks, maxBytes: destination.maxBytes,
    ...(ports.onProgress ? { onProgress: ({ bytes }: { bytes: number }) => ports.onProgress?.({ scope: authorization.scope, bytes, operationId }) } : {}),
    consume: (staged) => persist({ source: { ...info, identity: info.label }, name, signal, staged, mime: staged.contentType, destination, target, operationId }, aliases),
  }, { signal });
  ctx.signal.throwIfAborted();
  const receipt = source.kind === 'url'
    ? await ports.http!.withBody({ request: { method: 'GET', url: source.url, headers: {}, timeoutMs: 10_000, totalDeadlineMs: 120_000,
      maxResponseBytes: destination.maxBytes, signal: ctx.signal }, consume: ({ status, body, signal }) => {
      if (status !== 200) return invalid('The download source did not return a complete file.');
      return consume(body, signal ?? ctx.signal);
    } })
    : await ports.withSource({ ...authorization, source, identity: info.identity, signal: ctx.signal, consume });
  try { await ports.onSaved?.({ scope: authorization.scope, receipt }); }
  catch (error) {
    try { await ports.onRefreshError?.({ error }); }
    catch { /* A diagnostic failure cannot undo the completed save. */ }
  }
  return receipt;
}

export function createDownloadToolRegistrations(ports: DownloadBindings): ToolRegistration[] {
  const aliases = createDownloadExtensions();
  const save = createApprovalHandler({
    prepare: ({ ctx }) => prepareDownload(ports, ctx),
    describe({ prepared }): { ask: true; description: HumanConfirmSpec } {
      const { info, destination, target, name } = prepared;
      const location = target.kind === 'folder' ? target.relativePath : target.folderId;
      return { ask: true, description: { toolId: SAVE_ID, errorCode: 'DOWNLOAD', title: 'Save this download?', confirmLabel: 'Save download',
        details: [{ label: 'Source', value: info.label }, { label: 'Destination', value: location ? `${destination.label} / ${location}` : destination.label },
          { label: 'File name', value: name }, { label: 'Size', value: info.bytes === undefined ? `Unknown, capped at ${destination.maxBytes} bytes` : `${info.bytes} bytes` }],
      } };
    },
    askHuman: ({ ctx, description }, options) => ports.confirm({ ctx, spec: description }, options),
    notConfirmed: ({ reason }) => ({ saved: false, reason }),
    run: ({ ctx, prepared }) => saveDownload(ports, ctx, prepared, aliases),
  });

  return [
    { policy: ports.policy, descriptor: DESTINATIONS_DESCRIPTOR, handler: ctx => ports.listDestinations(owner(ctx)) },
    { policy: ports.policy, descriptor: RECEIPT_DESCRIPTOR,
      handler: ctx => ports.getReceipt({ ...owner(ctx), id: text(record(ctx.input, 'Download input').id, 'id') }) },
    { policy: ports.policy, descriptor: SAVE_DESCRIPTOR, handler: save },
  ];
}
