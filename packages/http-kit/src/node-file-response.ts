import { createReadStream, read } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { validateHeaderValue, type OutgoingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { bindNodeResponseLifetime } from './node-response-lifetime.js';
import { parseRangeHeader } from './core/range.js';

function validateFileHeader(name: string, value: string): void {
  // Reject whitespace-only values and controls, including tab, which Node otherwise accepts.
  if (!value.trim() || /[\u0000-\u001f\u007f-\u009f]/u.test(value)) {
    throw new TypeError(`Invalid ${name} for file response`);
  }
  validateHeaderValue(name, value);
}

function fileRange(header: string | undefined, size: number, invalidRange: 'ignore' | 'reject') {
  const parsed = parseRangeHeader({ header, totalLength: size });
  // The parser intentionally groups absent and malformed ranges. Reject only a supplied header.
  if (header !== undefined && parsed.kind === 'none' && invalidRange === 'reject') {
    return { kind: 'unsatisfiable' } as const;
  }
  return parsed;
}

async function streamFile(input: {
  file: FileHandle; response: ServerResponse; start: number; end: number; signal: AbortSignal;
}): Promise<void> {
  const { file, response, start, end, signal } = input;
  const source = createReadStream('', {
    fd: file.fd,
    start,
    end,
    autoClose: false,
    // Pipeline destroys its source on failure. Keep descriptor ownership in the caller's finally
    // even on that path, after ReadStream has waited for any in-flight read.
    fs: { read, close: (_fd, done) => done(null) },
  });
  const closed = new Promise<void>((resolve) => { source.once('close', resolve); });
  try {
    await pipeline(source, async function* (chunks) {
      for await (const chunk of chunks) yield chunk;
      // A concurrent truncate can produce a clean stream EOF with fewer bytes than advertised.
      if (source.bytesRead !== end - start + 1) throw new Error('Premature EOF while sending file');
    }, response, { signal });
  } finally {
    // Pipeline can finish before the ReadStream's destroy callback runs. Wait for it to drain
    // pending I/O before the owner closes the descriptor and the OS can reuse its number.
    source.destroy();
    await closed;
  }
}

interface FileResponseInput {
  request: IncomingMessage;
  response: ServerResponse;
  file: FileHandle;
  contentType: string;
  contentSecurityPolicy: string;
  disposition?: 'inline' | 'attachment' | undefined;
  /** Byte length of the regular file already admitted by the host. */
  admittedByteLength?: number;
}

type BuiltFileEncoding = 'br' | 'gzip';

interface BuiltFileOptions {
  /** Basename from the build manifest. */
  name: string;
  /** Exact content-hash token in the basename, as reported by the build. */
  contentHash?: string;
  /** Open a host-admitted precompressed copy, if available. The response owns the returned handle. */
  openCompressed?: (encoding: BuiltFileEncoding) => Promise<FileHandle | undefined>;
}

interface FileResponseOptions {
  invalidRange?: 'ignore' | 'reject';
  builtFile?: BuiltFileOptions;
  signal?: AbortSignal;
  /** Replaces the default representation headers on 416. Range and zero body length are always set. */
  rangeRefusalHeaders?: OutgoingHttpHeaders;
}

async function regularFileSize({ file, admittedByteLength }: Pick<FileResponseInput, 'file' | 'admittedByteLength'>): Promise<number> {
  // A host that already admitted the descriptor supplies the representation length directly.
  const metadata = admittedByteLength === undefined ? await file.stat() : undefined;
  const size = admittedByteLength ?? metadata!.size;
  // Only regular files have a meaningful and safely representable byte range here.
  if (metadata?.isFile() === false || !Number.isSafeInteger(size) || size < 0) {
    throw new TypeError('Expected a regular file with a safe byte length');
  }
  return size;
}

function encodingQualities(header: string | undefined): Map<string, number> {
  const qualities = new Map<string, number>();
  for (const item of (header ?? '').split(',')) {
    const match = /^\s*([\w*-]+)\s*(?:;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/i.exec(item);
    if (match) qualities.set(match[1]!.toLowerCase(), Number(match[2] ?? 1));
  }
  return qualities;
}

function builtCacheControl({ name, contentHash }: BuiltFileOptions): string {
  if (/\.html?$/i.test(name) || !contentHash || !/^[\w-]{8,128}$/.test(contentHash)) return 'no-store';
  const boundary = name.lastIndexOf('.');
  const stem = name.slice(0, boundary);
  const embedded = boundary > 0 && (stem.endsWith(`-${contentHash}`) || stem.endsWith(`.${contentHash}`));
  return embedded ? 'private, max-age=31536000, immutable' : 'no-store';
}

async function compressedFile(qualities: Map<string, number>, openCompressed: NonNullable<BuiltFileOptions['openCompressed']>) {
  const wildcard = qualities.get('*') ?? 0;
  const minimum = qualities.get('identity') ?? 0;
  const candidates = (['br', 'gzip'] as const).map(encoding => ({
    encoding, quality: qualities.get(encoding) ?? wildcard,
  })).filter(({ quality }) => quality > 0 && quality >= minimum).sort((a, b) => b.quality - a.quality);
  for (const { encoding } of candidates) {
    const file = await openCompressed(encoding);
    if (file) return { file, encoding };
  }
  return undefined;
}

async function respond(input: FileResponseInput, options: FileResponseOptions, signal: AbortSignal): Promise<void> {
  const { request, response, contentType, contentSecurityPolicy, disposition } = input;
  signal.throwIfAborted();

  // Reject unsupported methods before consulting the file metadata.
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { allow: 'GET, HEAD', 'content-length': 0 }).end();
    return;
  }

  validateFileHeader('content-type', contentType);
  validateFileHeader('content-security-policy', contentSecurityPolicy);
  // Guard JS callers too: the host supplies one of two dispositions, with no parameters.
  // Omission is useful for content that browsers should render inline.
  if (disposition !== undefined && disposition !== 'inline' && disposition !== 'attachment') {
    throw new TypeError('Invalid file disposition');
  }
  const { builtFile } = options;
  const headers: Record<string, string | number> = {
    'accept-ranges': 'bytes',
    'content-type': contentType,
    'content-security-policy': contentSecurityPolicy,
    ...(disposition !== undefined && { 'content-disposition': disposition }),
    'x-content-type-options': 'nosniff',
    ...(builtFile && { 'cache-control': builtCacheControl(builtFile) }),
  };
  if (builtFile?.openCompressed) {
    await sendBuiltRepresentation(input, options, headers, signal, builtFile.openCompressed);
    return;
  }
  await sendOpenedFile(input, options, headers, signal);
}

async function sendBuiltRepresentation(input: FileResponseInput, options: FileResponseOptions, headers: Record<string, string | number>,
  signal: AbortSignal, openCompressed: NonNullable<BuiltFileOptions['openCompressed']>): Promise<void> {
  headers.vary = varyAcceptEncoding(input.response);
  const qualities = encodingQualities(input.request.headers['accept-encoding']);
  const identityAllowed = (qualities.get('identity') ?? qualities.get('*')) !== 0;
  const preferIdentityRange = input.request.headers.range !== undefined && identityAllowed;
  const variant = preferIdentityRange ? undefined : await compressedFile(qualities, openCompressed);
  if (variant) {
    try {
      headers['content-encoding'] = variant.encoding;
      const { admittedByteLength: _identityLength, ...compressed } = input;
      await sendOpenedFile({ ...compressed, file: variant.file }, options, headers, signal);
    } finally {
      await variant.file.close();
    }
    return;
  }
  signal.throwIfAborted();
  if (!identityAllowed) {
    input.response.writeHead(406, { vary: headers.vary, 'cache-control': 'no-store', 'content-length': 0 }).end();
    return;
  }
  await sendOpenedFile(input, options, headers, signal);
}

async function sendOpenedFile(input: FileResponseInput, options: FileResponseOptions, headers: Record<string, string | number>, signal: AbortSignal): Promise<void> {
  const size = await regularFileSize(input);
  signal.throwIfAborted();
  await sendFileRange(input, options, headers, size, signal);
}

function varyAcceptEncoding(response: ServerResponse): string {
  const vary = String(response.getHeader('vary') ?? '');
  if (vary.split(',').some(value => ['*', 'accept-encoding'].includes(value.trim().toLowerCase()))) return vary;
  return vary ? `${vary}, Accept-Encoding` : 'Accept-Encoding';
}

async function sendFileRange(input: FileResponseInput, options: FileResponseOptions, headers: Record<string, string | number>, size: number, signal: AbortSignal): Promise<void> {
  const { request, response, file } = input;
  const range = fileRange(request.headers.range, size, options.invalidRange ?? 'ignore');
  // 416 reports the complete length without streaming any of the representation.
  if (range.kind === 'unsatisfiable') {
    const refusalHeaders = Object.fromEntries(Object.entries(options.rangeRefusalHeaders ?? headers)
      .map(([name, value]) => [name.toLowerCase(), value]));
    if (options.builtFile) {
      delete refusalHeaders['content-encoding'];
      refusalHeaders['cache-control'] = 'no-store';
      if (headers.vary) refusalHeaders.vary = headers.vary;
    }
    response.writeHead(416, { ...refusalHeaders, 'content-range': `bytes */${size}`, 'content-length': 0 }).end();
    return;
  }

  await sendRepresentation({ file, request, response, size, range, headers, signal });
}

async function sendRepresentation(input: {
  file: FileHandle; request: IncomingMessage; response: ServerResponse; size: number;
  range: Exclude<ReturnType<typeof fileRange>, { kind: 'unsatisfiable' }>;
  headers: Record<string, string | number>; signal: AbortSignal;
}): Promise<void> {
  const { file, request, response, size, range, headers, signal } = input;
  let start = 0;
  let end = size - 1;
  if (range.kind === 'range') {
    ({ start, end } = range);
    headers['content-range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['content-length'] = end - start + 1;
  response.writeHead(range.kind === 'range' ? 206 : 200, headers);
  // HEAD uses the GET headers, and an empty file has no valid inclusive stream end.
  if (request.method === 'HEAD' || size === 0) {
    response.end();
    return;
  }
  await streamFile({ file, response, start, end, signal });
}

/**
 * Sends an admitted file and takes ownership of its read-only handle on entry.
 * The host chooses the MIME type, CSP and disposition, and handles failures before headers.
 */
export async function sendFileResponse(input: FileResponseInput, options: FileResponseOptions = {}): Promise<void> {
  const { signal } = options;
  try {
    const lifetime = bindNodeResponseLifetime({ out: input.response });
    try {
      const combined = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
      await respond(input, options, combined);
    } finally {
      lifetime.dispose();
    }
  } finally {
    await input.file.close();
  }
}
