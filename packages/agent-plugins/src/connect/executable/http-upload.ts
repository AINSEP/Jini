import type { HttpClientPort, HttpRequest, HttpResponse } from '@jini-ai/core/primitives';
import type {
  AgentPluginHttpUpload, AgentPluginUploadCheckpoint, AgentPluginToolCapabilityScope,
} from '../../lifecycle/tools/capabilities.js';

export interface AgentPluginUploadFile {
  readonly size: number;
  read(input: { offset: number; length: number; signal: AbortSignal }): Promise<Uint8Array>;
  close(): Promise<void>;
}

/** Resolve a scoped, immutable file reference to a reader. The host alone chooses the disk path. */
export interface AgentPluginUploadFiles {
  open(input: AgentPluginToolCapabilityScope & { fileRef: string; signal: AbortSignal }): Promise<AgentPluginUploadFile>;
}

const defaultChunkBytes = 1024 * 1024;

function endpoint(raw: string, base?: URL): URL {
  const url = new URL(raw, base);
  // A session URL receives the creation request's authorization header.
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || (base && url.origin !== base.origin)) {
    throw new Error('The upload endpoint must use HTTPS and keep the same origin.');
  }
  return url;
}

function offsetOf(response: HttpResponse, name: string): number {
  const raw = response.headers[name];
  // Missing, fractional and out-of-range offsets cannot safely select a file chunk.
  if (raw === undefined || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    throw new Error('The upload service returned an invalid byte offset or length.');
  }
  return Number(raw);
}

type TusRequest = (url: URL, method: HttpRequest['method'], headers?: Record<string, string>, body?: Uint8Array) => Promise<HttpResponse>;

function bindRequest({ http, headers, signal, verifyActive }: {
  http: HttpClientPort; headers: Headers; signal: AbortSignal; verifyActive?: (() => void) | undefined;
}): TusRequest {
  return async (url, method, extra, body) => {
    // A tool can be revoked during disk I/O. Recheck immediately before every network write.
    verifyActive?.();
    signal.throwIfAborted();
    return http.send({ request: {
      url: url.href, method, headers: { ...Object.fromEntries(headers), 'tus-resumable': '1.0.0', ...extra },
      idleTimeoutMs: 30_000, maxResponseBytes: 16 * 1024, signal,
      ...(body === undefined ? {} : { body }),
    } }, { redirect: 'error' });
  };
}

async function startSession(request: TusRequest, url: URL, size: number): Promise<URL> {
  const response = await request(url, 'POST', { 'upload-length': String(size) });
  // Creating a session can have succeeded even when its response is lost. The client never retries POST.
  if (response.status !== 201 || !response.headers.location) throw new Error('The upload service did not create a session.');
  return endpoint(response.headers.location, url);
}

async function resumeSession(request: TusRequest, url: URL, size: number): Promise<number> {
  const response = await request(url, 'HEAD');
  if (![200, 204].includes(response.status) || offsetOf(response, 'upload-length') !== size) {
    throw new Error('The upload session is unavailable or its file length changed.');
  }
  const offset = offsetOf(response, 'upload-offset');
  if (offset > size) throw new Error('The upload service returned an offset beyond the file.');
  return offset;
}

async function transfer({ file, checkpoint, url, offset, chunkBytes, signal, request, progress }: {
  file: AgentPluginUploadFile; checkpoint: AgentPluginUploadCheckpoint; url: URL; offset: number; chunkBytes: number; signal: AbortSignal;
  request: TusRequest; progress: NonNullable<Parameters<AgentPluginHttpUpload>[1]>['onProgress'];
}) {
  await progress?.({ bytesSent: offset, bytesTotal: file.size, checkpoint });
  while (offset < file.size) {
    signal.throwIfAborted();
    const length = Math.min(chunkBytes, file.size - offset);
    const bytes = await file.read({ offset, length, signal });
    // Resume always uses HEAD; blindly repeating an interrupted PATCH could duplicate bytes.
    if (bytes.byteLength !== length) throw new Error('The selected file changed during upload.');
    const response = await request(url, 'PATCH', {
      'content-type': 'application/offset+octet-stream', 'upload-offset': String(offset),
    }, bytes);
    if (response.status !== 204 || offsetOf(response, 'upload-offset') !== offset + length) {
      throw new Error('The chunk was not acknowledged. Resume the upload to check the saved offset.');
    }
    offset += length;
    await progress?.({ bytesSent: offset, bytesTotal: file.size, checkpoint });
  }
  signal.throwIfAborted();
  return { checkpoint, bytesSent: offset };
}

type HostUploadOptions = NonNullable<Parameters<AgentPluginHttpUpload>[1]> & {
  verifyActive?: () => void;
};

export function bindHttpUpload({ http, files, scope, apiOrigins, chunkBytes = defaultChunkBytes }: {
  http: HttpClientPort; files: AgentPluginUploadFiles; scope: AgentPluginToolCapabilityScope;
  apiOrigins: () => Promise<readonly string[]>; chunkBytes?: number;
}): AgentPluginHttpUpload {
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > 8 * defaultChunkBytes) {
    throw new Error('Upload chunks must be between one byte and eight MiB.');
  }
  return async ({ url: raw, fileRef, resume }, { signal: cancel, headers, onProgress, verifyActive }: HostUploadOptions = {}) => {
    const url = endpoint(raw);
    const signal = AbortSignal.any([scope.signal, cancel].filter((value): value is AbortSignal => value !== undefined));
    signal.throwIfAborted();
    if (!(await apiOrigins()).includes(url.origin)) throw new Error('The upload origin is absent from the plugin API configuration.');
    const previous = resume ? validateCheckpoint({ resume, url, fileRef }) : undefined;
    verifyActive?.();
    signal.throwIfAborted();
    const file = await files.open({ ...scope, fileRef, signal });
    try {
      if (!Number.isSafeInteger(file.size) || file.size < 0) throw new Error('The selected file has an invalid size.');
      const request = bindRequest({ http, headers: new Headers(headers), signal, verifyActive });
      const target = previous ?? await startSession(request, url, file.size);
      const checkpoint = Object.freeze({ url: target.href, endpoint: url.href, fileRef });
      const offset = previous ? await resumeSession(request, target, file.size) : 0;
      return await transfer({ file, checkpoint, url: target, offset, chunkBytes, signal, request, progress: onProgress });
    } finally {
      await file.close();
    }
  };
}

function validateCheckpoint({ resume, url, fileRef }: { resume: AgentPluginUploadCheckpoint; url: URL; fileRef: string }): URL {
  if (resume.fileRef !== fileRef || resume.endpoint !== url.href) throw new Error('The upload checkpoint belongs to another file or endpoint.');
  return endpoint(resume.url, url);
}
