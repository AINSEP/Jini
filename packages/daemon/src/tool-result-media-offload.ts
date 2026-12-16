import { randomUUID } from 'node:crypto';
import type { ObjectStore } from '@jini-ai/core/object-store';
import { isNonArrayRecord } from '@jini-ai/core/records';

/**
 * Moves a tool result's inline screenshots out of the run's events and into the host's object store,
 * at the moment the event is emitted.
 *
 * ## Why at emit, and not in each parser
 *
 * Image bytes reach a run's `tool_result` events from four producers: the agent-runtime stream
 * parsers (each CLI's tool results, split by `splitMcpResultImages` or its own image reader), the
 * delegated-tool bridge and the executor's injected tools. All four end in `RunLifecycle.emit`, and everything that keeps or forwards an event
 * reads it after that point: the event log, every SSE subscriber, a host that saves each event, the
 * chat client that parses each frame. Offloading here covers every producer with one rule, and it
 * runs before the first copy is made. Doing it inside each parser would need four copies of the same
 * code, and the agent runtime cannot reach a host's store anyway.
 *
 * ## What a reference looks like
 *
 * The inline block `{type:'image', mimeType, data}` becomes `{type:'image', mimeType, url, byteLength}`
 * (`ToolResultImageReference` in `@jini-ai/core`). Saved inline events keep rendering, because the
 * client still accepts `data`. The default URL is the same-origin path of the daemon's run media route
 * (`/api/runs/:runId/media/:mediaId`), so the run's own access gate covers its pictures.
 *
 * ## What is left inline, on purpose
 *
 * - Small images (under `minBase64Chars`): a store round trip costs more than the bytes it saves.
 * - Types other than PNG, JPEG, GIF and WebP: the media route serves only those, so a browser never
 *   sniffs a stored SVG or HTML file as a document on the daemon's origin.
 * - Data that is not valid base64, or decodes to more than `maxBytes`: the store is not asked to keep
 *   something no renderer could show.
 * - Any block whose save fails or times out. The event is still emitted with its pixels, and the
 *   failure goes to the lifecycle's internal-error sink. Losing a screenshot is worse than a large event.
 */
export interface ToolResultMediaStoreOptions {
  /** The host's object store (`@jini-ai/core/object-store`). Objects are keyed under `tool-result-media/`. */
  readonly store: ObjectStore;
  /**
   * The URL written into a reference. Defaults to the same-origin path of the run media route. A host
   * whose store has public URLs, or that serves the route under another prefix, supplies its own.
   *
   * The default is a relative path, so it loads only when the chat UI is served from the daemon's own
   * origin. A UI on another origin, or loaded from `file://` (a packaged desktop shell), must pass an
   * absolute URL here. The client loads it with a plain `<img>`, which cannot send an `Authorization`
   * header (the same limit as the run's `EventSource` stream), so the URL must be readable by
   * whatever credential an `<img>` carries: a cookie, a signed URL or a token in the URL.
   */
  readonly urlFor?: (required: { readonly runId: string; readonly mediaId: string }) => string;
  /** Base64 length below which an image stays inline. Defaults to {@link DEFAULT_TOOL_RESULT_MEDIA_MIN_BASE64_CHARS}. */
  readonly minBase64Chars?: number;
  /** Largest decoded image saved; larger ones stay inline. Defaults to {@link DEFAULT_TOOL_RESULT_MEDIA_MAX_BYTES}. */
  readonly maxBytes?: number;
  /** How long one save may take before the block stays inline. Defaults to {@link DEFAULT_TOOL_RESULT_MEDIA_PUT_TIMEOUT_MS}. */
  readonly putTimeoutMs?: number;
}

/** 4 KiB of base64 is about 3 KiB of image: anything smaller is cheaper to keep in the event. */
export const DEFAULT_TOOL_RESULT_MEDIA_MIN_BASE64_CHARS = 4096;
/** Matches the 32 MiB a single object-store put is commonly sized for. */
export const DEFAULT_TOOL_RESULT_MEDIA_MAX_BYTES = 32 * 1024 * 1024;
/** Emits for one run wait behind a slow save, so it is bounded. */
export const DEFAULT_TOOL_RESULT_MEDIA_PUT_TIMEOUT_MS = 10_000;

/** The raster types the media route will serve, by the file extension a media id carries. */
const MEDIA_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};
const EXTENSION_BY_MEDIA_TYPE: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

/** A media id is a v4-shaped UUID and one allowed extension; nothing else ever reaches a store key. */
const MEDIA_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|gif|webp)$/u;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u;

/**
 * The store key for one run's media object. The run id is URI-encoded so it is one path segment, and
 * `.`/`..` are refused, so no run id can climb out of `tool-result-media/`.
 *
 * @returns The key, or `undefined` when either id is not safe to use as a key.
 * @complexity O(id length).
 */
export function toolResultMediaKey({ runId, mediaId }: { readonly runId: string; readonly mediaId: string }, _optional: Record<string, never> = {}): string | undefined {
  const segment = encodeURIComponent(runId);
  if (segment === '' || segment === '.' || segment === '..' || !MEDIA_ID.test(mediaId)) return undefined;
  return `tool-result-media/${segment}/${mediaId}`;
}

/**
 * The content type the media route serves for `mediaId`, read from its extension.
 *
 * @returns One of the four raster types, or `undefined` when `mediaId` is not a valid media id.
 * @complexity O(id length).
 */
export function toolResultMediaType({ mediaId }: { readonly mediaId: string }, _optional: Record<string, never> = {}): string | undefined {
  const match = MEDIA_ID.exec(mediaId);
  return match === null ? undefined : MEDIA_TYPE_BY_EXTENSION[match[1]!];
}

/**
 * The default reference URL: the run media route's same-origin path. It is relative, so it suits a UI
 * served by the daemon itself; a cross-origin or `file://` UI needs a host `urlFor` (see its doc).
 */
export function defaultToolResultMediaUrl({ runId, mediaId }: { readonly runId: string; readonly mediaId: string }, _optional: Record<string, never> = {}): string {
  return `/api/runs/${encodeURIComponent(runId)}/media/${mediaId}`;
}

/** An inline image block worth moving: a raster type the route serves and enough base64 to matter. */
interface InlineImage {
  readonly type: 'image';
  readonly mimeType: string;
  readonly data: string;
  readonly [key: string]: unknown;
}

/** `value` as a plain object, or `undefined` for anything else (arrays included). */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  const holder = { value };
  return isNonArrayRecord(holder) ? holder.value : undefined;
}

function offloadCandidate({ block: value, minBase64Chars }: { readonly block: unknown; readonly minBase64Chars: number }): InlineImage | undefined {
  const block = asRecord(value);
  if (block === undefined || block.type !== 'image') return undefined;
  if (typeof block.mimeType !== 'string' || typeof block.data !== 'string') return undefined;
  if (block.data.length < minBase64Chars) return undefined;
  if (EXTENSION_BY_MEDIA_TYPE[block.mimeType.toLowerCase()] === undefined) return undefined;
  return block as InlineImage;
}

/**
 * Whether an emitted event might carry an image worth moving. A cheap check, so an emit with no
 * image never waits behind another run's save.
 *
 * @complexity O(media blocks).
 */
export function hasOffloadableToolResultMedia({ event, data, minBase64Chars }: { readonly event: string; readonly data: unknown; readonly minBase64Chars: number }): boolean {
  const record = asRecord(data);
  if (event !== 'agent' || record === undefined || record.type !== 'tool_result' || !Array.isArray(record.media)) return false;
  return record.media.some((block) => offloadCandidate({ block, minBase64Chars }) !== undefined);
}

/** Thrown when a save outlives its timeout, so the internal-error report says why. */
class ToolResultMediaTimeout extends Error {
  constructor(timeoutMs: number) {
    super(`tool-result media save took longer than ${timeoutMs} ms; the image stays inline`);
    this.name = 'ToolResultMediaTimeout';
  }
}

async function putWithTimeout({ store, key, bytes, contentType, timeoutMs }: {
  readonly store: ObjectStore; readonly key: string; readonly bytes: Uint8Array; readonly contentType: string; readonly timeoutMs: number;
}): Promise<void> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new ToolResultMediaTimeout(timeoutMs);
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });
  try {
    // A store that ignores `signal` is still bounded by the race.
    await Promise.race([store.put({ key, bytes }, { contentType, signal: controller.signal }), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** Outcome of one block: its replacement and the key it was saved under, or the block itself plus the error that kept it inline. */
type BlockOutcome = { readonly block: unknown; readonly key?: string; readonly error?: unknown };

async function offloadBlock({ runId, block, options }: {
  readonly runId: string; readonly block: unknown; readonly options: Required<Omit<ToolResultMediaStoreOptions, 'urlFor'>> & Pick<ToolResultMediaStoreOptions, 'urlFor'>;
}): Promise<BlockOutcome> {
  const image = offloadCandidate({ block, minBase64Chars: options.minBase64Chars });
  if (image === undefined || !BASE64.test(image.data)) return { block };
  const bytes = Buffer.from(image.data, 'base64');
  if (bytes.byteLength === 0 || bytes.byteLength > options.maxBytes) return { block };
  const mediaId = `${randomUUID()}.${EXTENSION_BY_MEDIA_TYPE[image.mimeType.toLowerCase()]!}`;
  const key = toolResultMediaKey({ runId, mediaId });
  if (key === undefined) return { block };
  try {
    await putWithTimeout({ store: options.store, key, bytes, contentType: image.mimeType, timeoutMs: options.putTimeoutMs });
  } catch (error) {
    return { block, error };
  }
  const { data: _data, ...rest } = image;
  const url = (options.urlFor ?? defaultToolResultMediaUrl)({ runId, mediaId });
  return { block: { ...rest, url, byteLength: bytes.byteLength }, key };
}

/** What one offload did: the data to log, and the store keys it saved (empty when nothing moved). */
export interface ToolResultMediaOffload {
  readonly data: unknown;
  readonly keys: readonly string[];
}

/**
 * Returns `data` with each large inline image in a `tool_result`'s `media` saved to the store and
 * replaced by a reference, plus the keys it saved, so a caller that then refuses the event can delete
 * them ({@link deleteToolResultMedia}). Every other field, and every block left inline, is kept as it was.
 *
 * @param onError - Told about each block whose save failed; that block stays inline.
 * @returns The same `data` object when nothing was moved, else a shallow copy with a new `media`.
 * @complexity O(total image bytes) for the base64 check and decode, plus one store put per image.
 */
export async function offloadToolResultMediaWithKeys({ runId, event, data, options, onError }: {
  readonly runId: string;
  readonly event: string;
  readonly data: unknown;
  readonly options: ToolResultMediaStoreOptions;
  readonly onError: (error: unknown) => void;
}): Promise<ToolResultMediaOffload> {
  const resolved = {
    store: options.store,
    ...(options.urlFor ? { urlFor: options.urlFor } : {}),
    minBase64Chars: options.minBase64Chars ?? DEFAULT_TOOL_RESULT_MEDIA_MIN_BASE64_CHARS,
    maxBytes: options.maxBytes ?? DEFAULT_TOOL_RESULT_MEDIA_MAX_BYTES,
    putTimeoutMs: options.putTimeoutMs ?? DEFAULT_TOOL_RESULT_MEDIA_PUT_TIMEOUT_MS,
  };
  if (!hasOffloadableToolResultMedia({ event, data, minBase64Chars: resolved.minBase64Chars })) return { data, keys: [] };
  const record = data as { readonly media: readonly unknown[] };
  const outcomes = await Promise.all(record.media.map((block) => offloadBlock({ runId, block, options: resolved })));
  for (const outcome of outcomes) if ('error' in outcome) onError(outcome.error);
  const keys = outcomes.flatMap((outcome) => (outcome.key === undefined ? [] : [outcome.key]));
  if (keys.length === 0) return { data, keys };
  return { data: { ...record, media: outcomes.map((outcome) => outcome.block) }, keys };
}

/**
 * {@link offloadToolResultMediaWithKeys} without the keys: the data to log.
 *
 * @complexity As {@link offloadToolResultMediaWithKeys}.
 */
export async function offloadToolResultMedia(required: Parameters<typeof offloadToolResultMediaWithKeys>[0]): Promise<unknown> {
  return (await offloadToolResultMediaWithKeys(required)).data;
}

/**
 * Deletes objects an offload saved for an event that was then refused (the run ended while the
 * save was in flight), so no stored image is left that no event points to. Best-effort: each failure
 * goes to `onError` and the rest are still deleted; it never rejects.
 *
 * @complexity One store delete per key, in parallel.
 */
export async function deleteToolResultMedia({ store, keys, onError }: { readonly store: ObjectStore; readonly keys: readonly string[]; readonly onError: (error: unknown) => void }, _optional: Record<string, never> = {}): Promise<void> {
  await Promise.all(keys.map(async (key) => {
    try {
      await store.delete({ key });
    } catch (error) {
      onError(error);
    }
  }));
}
