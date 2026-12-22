import { detectUnicodeEncoding } from '@jini-ai/core/text';
import type { AssetBlobRepoPort, BlobStorePort, MediaRepoPort } from './ports.js';
import { MediaNotFoundError, MediaValidationError, type MediaRecord } from './types.js';
import { decodeDocumentUtf8, MAX_DOCUMENT_BYTES } from './document-ingress.js';
import { documentContentType, DOCUMENT_CONTENT_TYPES } from './document-types.js';

import { DOCUMENT_EXTRACTION_LIMITS, DocumentTextExtractionError, type DocumentTextExtractorPort } from './document-text.js';

export const DOCUMENT_TEXT_PAGE_BYTES = 64 * 1024;
const MAX_CONCURRENT_DOCUMENT_READS = 2;
const DOCUMENT_READ_TIMEOUT_MS = 30_000;

/** A hash may have several editorial owners. Private-only bytes cannot be exposed by a caller
 * inventing a new media id; a live ordinary-media owner makes those same bytes publishable.
 * Purge removes editorial rows before GC removes bytes. Only recorded document ownership
 * denies retained bytes; ordinary orphan/tombstone metadata and peer-staged bytes remain usable.
 * O(n) media scan plus one indexed blob lookup; never loads blob bytes. */
export async function isDocumentOnlyBlob(required: {
  deps: { mediaRepo: MediaRepoPort; blobRepo: AssetBlobRepoPort }; input: { workspaceId: string; sha256: string };
}, _optional: Record<string, never> = {}): Promise<boolean> {
  const rows = await required.deps.mediaRepo.list({ workspaceId: required.input.workspaceId });
  let document = false;
  for (const row of rows) {
    if (row.source.sha256 !== required.input.sha256) continue;
    if (liveOrdinaryMedia(row)) return false;
    if (row.kind === 'document' || row.source.private) document = true;
  }
  return document || (await required.deps.blobRepo.findByHash(required.input))?.documentOwned === true;
}

function liveOrdinaryMedia(row: MediaRecord): boolean {
  return row.kind !== 'document' && !row.source.private && row.status === 'active';
}

type DocumentReadDeps = { mediaRepo: MediaRepoPort; blobRepo: AssetBlobRepoPort; blobStore: BlobStorePort; documentTextExtractors?: readonly DocumentTextExtractorPort[] | undefined };
const TEXT_DOCUMENT_TYPES = ['text/markdown', 'text/plain', 'text/csv', 'application/json'];

/** Text formats retain their decoder; binary formats require a host-selected adapter. */
function findDocumentExtractor({ deps, type }: { deps: DocumentReadDeps; type: string },
  _optional: Record<string, never> = {}): DocumentTextExtractorPort | undefined {
  if (TEXT_DOCUMENT_TYPES.includes(type)) return undefined;
  const extractor = deps.documentTextExtractors?.find(candidate => candidate.contentType === type);
  if (extractor) return extractor;
  if (type === DOCUMENT_CONTENT_TYPES.pdf || type === DOCUMENT_CONTENT_TYPES.docx) {
    throw new DocumentTextExtractionError({ code: 'DOCUMENT_TEXT_UNAVAILABLE', message: 'extraction unavailable — configure a document-text adapter for this format' });
  }
  throw new MediaValidationError({ message: 'This document supports download only; text extraction is unavailable' });
}

/** Resolve an active private document within its workspace before selecting extraction. */
async function findTextDocument(deps: DocumentReadDeps, { workspaceId, id }: { workspaceId: string; id: string }) {
  const media = await deps.mediaRepo.findById({ workspaceId, id });
  if (!media || media.kind !== 'document' || media.status !== 'active') throw new MediaNotFoundError({ message: 'document was not found' });
  const type = documentContentType({ filename: media.originalFilename ?? '' });
  return { media, extractor: findDocumentExtractor({ deps, type }) };
}

/** Refuses an oversized blob by its stored size when the store can report it, before loading it. */
async function loadDocumentBytes(deps: DocumentReadDeps, { workspaceId, sha256 }: { workspaceId: string; sha256: string }): Promise<Uint8Array> {
  const blob = await deps.blobRepo.findByHash({ workspaceId, sha256 });
  if (!blob) throw new Error('document source blob is missing');
  const size = await deps.blobStore.sizeOf?.({ storageKey: blob.storageKey });
  if (size != null && size > MAX_DOCUMENT_BYTES) throw new MediaValidationError({ message: `document exceeds the ${MAX_DOCUMENT_BYTES / (1024 * 1024)} MiB limit` });
  const bytes = await deps.blobStore.get({ storageKey: blob.storageKey });
  if (bytes.byteLength > MAX_DOCUMENT_BYTES) throw new MediaValidationError({ message: `document exceeds the ${MAX_DOCUMENT_BYTES / (1024 * 1024)} MiB limit` });
  return bytes;
}

const isUtf8Continuation = (byte: number) => (byte & 0xc0) === 0x80;

function assertPageStart(bytes: Uint8Array, offset: number): void {
  if (bytes.byteLength > MAX_DOCUMENT_BYTES || offset > bytes.byteLength || (offset < bytes.length && isUtf8Continuation(bytes[offset]!))) throw new MediaValidationError({ message: 'invalid document size or UTF-8 byte offset' });
}

/** Enforce the shared port's output bounds before allocating UTF-8 bytes for response paging. */
async function extractDocumentBytes({ extractor, source, signal }: { extractor: DocumentTextExtractorPort; source: Uint8Array; signal: AbortSignal }) {
  const extraction = await extractor.extract({ bytes: source, limits: DOCUMENT_EXTRACTION_LIMITS }, { signal });
  signal.throwIfAborted();
  if (extraction.text.length > DOCUMENT_EXTRACTION_LIMITS.maxCharacters ||
      (extraction.pagesRead ?? 0) > DOCUMENT_EXTRACTION_LIMITS.maxPages) {
    throw new MediaValidationError({ message: 'document extractor exceeded its output limits' });
  }
  const { text, truncated, ...pageCounts } = extraction;
  return { bytes: new TextEncoder().encode(text), metadata: { extractionTruncated: truncated, ...pageCounts } };
}

export interface DocumentTextPage {
  id: string; text: string; offset: number; nextOffset: number | null; totalBytes: number; truncated: boolean; untrusted: true;
  /** Extraction cutoff differs from response paging: nextOffset never promises omitted source. */
  extractionTruncated?: boolean;
  pagesRead?: number;
  totalPages?: number;
}

type PreparedDocumentText = { bytes: Uint8Array; metadata: Pick<DocumentTextPage, 'extractionTruncated' | 'pagesRead' | 'totalPages'> };
type DocumentTextIdentity = { key: string; owners: readonly unknown[] };
type CachedDocumentText = DocumentTextIdentity & { value: PreparedDocumentText; expiry: ReturnType<typeof setTimeout> };
type DocumentTextCache = Set<CachedDocumentText>;

/** Repository and adapter identities isolate hosts even when ids/hashes match. O(1), four owners. */
function sameTextSource(cached: DocumentTextIdentity, identity: DocumentTextIdentity): boolean {
  return cached.key === identity.key && cached.owners.every((owner, index) => owner === identity.owners[index]);
}

/** At most two prepared documents, 100 MiB combined, for sixty seconds. Cache only paged text;
 * never failures, source buffers of binary formats, or caller authorization decisions.
 * @complexity O(1): scans at most two entries; expiry releases bytes even with no further reads. */
function retainDocumentText({ cache, identity, value }: { cache: DocumentTextCache; identity: DocumentTextIdentity; value: PreparedDocumentText }): void {
  for (const entry of cache) {
    if (sameTextSource(entry, identity)) { clearTimeout(entry.expiry); cache.delete(entry); }
  }
  if (value.bytes.length <= DOCUMENT_TEXT_PAGE_BYTES) return;
  let retainedBytes = [...cache].reduce((total, entry) => total + entry.value.bytes.length, 0);
  while (cache.size >= 2 || retainedBytes + value.bytes.length > MAX_DOCUMENT_BYTES) {
    const oldest = cache.values().next().value!;
    clearTimeout(oldest.expiry);
    cache.delete(oldest);
    retainedBytes -= oldest.value.bytes.length;
  }
  const entry: CachedDocumentText = { ...identity, value, expiry: setTimeout(() => cache.delete(entry), 60_000) };
  entry.expiry.unref?.();
  cache.add(entry);
}

/** Read source as untrusted data, never instructions. Authorize at the host boundary before calling.
 * Byte offsets and UTF-8 boundaries guarantee pages of at most 64 KiB without character loss.
 * Two reads may each load 100 MiB; a reader additionally retains at most 100 MiB of prepared text
 * for sixty seconds, avoiding repeated source loads/extraction when following offsets.
 * Extraction adds at most 1M UTF-16 units plus their UTF-8 bytes, excluding adapter workspace.
 * @throws DocumentTextExtractionError when extraction is unavailable, fails or exceeds its deadline. */
export const readDocumentText = createDocumentTextReader({});

/** Create one admission owner for a host's document reads. The default reader above is shared
 * process-wide by existing callers: two admitted reads budget at most 100 MiB of source, plus
 * the bounded prepared-text cache. Further reads wait their turn, and stop waiting on abort.
 * Detached SDK work must cooperate with cancellation to release its allocation; the admission budget cannot preempt synchronous or non-cooperative parsers.
 * @complexity O(1) admission state per reader; source work is delegated to the bounded page reader. */
export function createDocumentTextReader(_required: Record<string, never>, _optional: Record<string, never> = {}) {
  const admission = createReadAdmission({ slots: MAX_CONCURRENT_DOCUMENT_READS });
  const cache: DocumentTextCache = new Set();
  return async function read(required: {
    deps: DocumentReadDeps;
    input: { workspaceId: string; id: string; offset?: number | undefined };
  }, { signal }: { signal?: AbortSignal | undefined } = {}): Promise<DocumentTextPage> {
    await admission.enter({ signal });
    // The deadline starts here, not while waiting, so a queued read keeps its full time to finish.
    try { return await readBeforeDeadline({ ...required, cache }, { signal }); }
    finally { admission.leave(); }
  };
}

/** First come, first served. A waiting read holds no source bytes, so a batch of uploads can wait
 * for the memory budget instead of failing. Every admitted read ends within its deadline, which
 * means the queue always moves; an aborted waiter leaves it at once and rejects with its reason.
 * @complexity O(1) to enter, leave or abort. */
function createReadAdmission({ slots }: { slots: number }, _optional: Record<string, never> = {}) {
  let active = 0;
  const waiting = new Set<() => void>();
  return {
    async enter({ signal }: { signal: AbortSignal | undefined }): Promise<void> {
      signal?.throwIfAborted();
      if (active < slots) { active++; return; }
      await new Promise<void>((resolve, reject) => {
        const stop = () => { waiting.delete(admit); reject(signal!.reason); };
        const admit = () => { signal?.removeEventListener('abort', stop); resolve(); };
        waiting.add(admit);
        signal?.addEventListener('abort', stop, { once: true });
      });
    },
    /** Hand the slot straight to the next waiter: `active` never dips, so a new read cannot overtake. */
    leave(): void {
      const next = waiting.values().next().value;
      if (!next) { active--; return; }
      waiting.delete(next);
      next();
    },
  };
}

/** Bound all repository/parser waits and notify cooperative adapters; never retain an admission
 * slot indefinitely. The timer/listener are removed on success, failure and cancellation.
 * Adapters must honor cancellation; a synchronous parser cannot be preempted on this thread. */
async function readBeforeDeadline(required: { cache: DocumentTextCache; deps: DocumentReadDeps; input: { workspaceId: string; id: string; offset?: number | undefined } },
  { signal }: { signal?: AbortSignal | undefined }) {
  const deadline = new AbortController();
  const bounded = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  const timer = setTimeout(() => deadline.abort(new DocumentTextExtractionError({ code: 'DOCUMENT_TEXT_FAILED',
    message: 'Document text reading exceeded the 30-second limit. Try a smaller document or retry the read.' })), DOCUMENT_READ_TIMEOUT_MS);
  let rejectAborted!: (reason: unknown) => void;
  const stopped = new Promise<never>((_resolve, reject) => { rejectAborted = reject; });
  const abort = () => rejectAborted(bounded.reason);
  bounded.addEventListener('abort', abort, { once: true });
  try {
    bounded.throwIfAborted();
    return await Promise.race([readDocumentTextPage(required, { signal: bounded }), stopped]);
  } finally {
    clearTimeout(timer);
    bounded.removeEventListener('abort', abort);
  }
}

/** Keep the source and extraction allocations inside the in-process read admission boundary. */
async function readDocumentTextPage(required: { cache: DocumentTextCache; deps: DocumentReadDeps; input: { workspaceId: string; id: string; offset?: number | undefined } },
  { signal }: { signal: AbortSignal }): Promise<DocumentTextPage> {
  const { deps, input } = required;
  const offset = input.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) throw new MediaValidationError({ message: 'offset must be a non-negative byte offset' });
  const { media, extractor } = await findTextDocument(deps, input);
  signal.throwIfAborted();
  const identity = { key: JSON.stringify([input.workspaceId, media.id, media.source.sha256]),
    owners: [deps.mediaRepo, deps.blobRepo, deps.blobStore, extractor] };
  const prepared = offset > 0 ? [...required.cache].find(entry => sameTextSource(entry, identity))?.value : undefined;
  const { bytes, metadata } = prepared ?? await prepareDocumentText({ deps, media, extractor, signal });
  signal.throwIfAborted();
  assertPageStart(bytes, offset);
  if (!prepared) retainDocumentText({ cache: required.cache, identity, value: { bytes, metadata } });
  const end = pageEnd({ bytes, offset });
  const truncated = end < bytes.length;
  return { id: media.id, text: decodeDocumentUtf8({ bytes: bytes.subarray(offset, end) }), offset,
    nextOffset: truncated ? end : null, totalBytes: bytes.length, truncated, untrusted: true,
    ...metadata };
}

/** One page ends at most DOCUMENT_TEXT_PAGE_BYTES on, backed off so a UTF-8 character is never split. */
function pageEnd({ bytes, offset }: { bytes: Uint8Array; offset: number }, _optional = {}): number {
  let end = Math.min(bytes.length, offset + DOCUMENT_TEXT_PAGE_BYTES);
  while (end < bytes.length && isUtf8Continuation(bytes[end]!)) end--;
  return end;
}

/** Page offsets count UTF-8 bytes, so UTF-16 text is converted once, before paging. */
function utf8Bytes(source: Uint8Array): Uint8Array {
  return detectUnicodeEncoding({ bytes: source }) === 'utf-8' ? source : new TextEncoder().encode(decodeDocumentUtf8({ bytes: source }));
}

/** Source bytes are discarded after binary extraction; only the bounded text is retained. */
async function prepareDocumentText({ deps, media, extractor, signal }: { deps: DocumentReadDeps; media: MediaRecord; extractor: DocumentTextExtractorPort | undefined; signal: AbortSignal }): Promise<PreparedDocumentText> {
  const source = await loadDocumentBytes(deps, { workspaceId: media.workspaceId, sha256: media.source.sha256 });
  signal.throwIfAborted();
  return extractor ? extractDocumentBytes({ extractor, source, signal }) : { bytes: utf8Bytes(source), metadata: {} };
}
