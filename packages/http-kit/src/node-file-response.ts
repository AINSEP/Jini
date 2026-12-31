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

function validateDisposition(disposition: string | undefined): void {
  // Guard JS callers too: the host supplies one of two dispositions, with no parameters.
  // Omission is useful for content that browsers should render inline.
  if (disposition !== undefined && disposition !== 'inline' && disposition !== 'attachment') {
    throw new TypeError('Invalid file disposition');
  }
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
  admittedByteLength?: number | undefined;
}

type AssetEncoding = 'br' | 'gzip';

interface BuiltAssetOptions {
  /** Set only when the build manifest confirms a content hash in the requested file name. */
  contentHashed?: boolean;
  /** Opens a precompressed sibling through the same admission rules as the original file. */
  openCompressed?: (encoding: AssetEncoding) => Promise<FileHandle | undefined>;
}

interface BuiltFileOptions {
  /** Basename from the build manifest. */
  name: string;
  /** Exact content-hash token in the basename, as reported by the build. */
  contentHash?: string;
  /** Opens a host-admitted precompressed copy. The response owns the returned handle. */
  openCompressed?: BuiltAssetOptions['openCompressed'];
}

interface FileResponseOptions {
  /** Opt in with a manifest basename and, when present, its exact content hash. */
  builtFile?: BuiltFileOptions;
  /** Opt in only when serving built static files. */
  builtAsset?: BuiltAssetOptions;
  invalidRange?: 'ignore' | 'reject';
  signal?: AbortSignal;
  /** Replaces the default representation headers on 416. Range and zero body length are always set. */
  rangeRefusalHeaders?: OutgoingHttpHeaders;
}

async function regularFileSize({ file, admittedByteLength }: FileResponseInput): Promise<number> {
  // A host that already admitted the descriptor supplies the representation length directly.
  const metadata = admittedByteLength === undefined ? await file.stat() : undefined;
  const size = admittedByteLength ?? metadata!.size;
  // Only regular files have a meaningful and safely representable byte range here.
  if (metadata?.isFile() === false || !Number.isSafeInteger(size) || size < 0) {
    throw new TypeError('Expected a regular file with a safe byte length');
  }
  return size;
}

function encodingPreferences(header: string) {
  const choices = new Map(header.split(',').map((entry) => {
    const [coding = '', ...parameters] = entry.trim().toLowerCase().split(';');
    const quality = parameters.find((parameter) => /^\s*q=/u.test(parameter));
    const value = quality === undefined ? '1' : quality.trim().slice(2).trim();
    return [coding.trim(), /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/u.test(value) ? Number(value) : 0] as const;
  }));
  return {
    identity: choices.get('identity') ?? (choices.get('*') === 0 ? 0 : undefined),
    quality: (encoding: AssetEncoding) => choices.get(encoding) ?? choices.get('*') ?? 0,
  };
}

function preferredAssetEncodings({ identity, quality }: ReturnType<typeof encodingPreferences>): AssetEncoding[] {
  const candidates: AssetEncoding[] = ['br', 'gzip'];
  const minimum = identity ?? 0;
  return candidates.filter((encoding) => {
    const value = quality(encoding);
    return value !== 0 && value >= minimum;
  }).sort((a, b) => quality(b) - quality(a));
}

async function openCompressedAsset(request: IncomingMessage, asset: BuiltAssetOptions | undefined, signal: AbortSignal) {
  if (!asset?.openCompressed) return undefined;
  const preferences = encodingPreferences(request.headers['accept-encoding'] ?? '');
  // Range offsets refer to the original file. HTML is negotiated like any other file: supplying
  // openCompressed is the host's opt-in. Only the cache policy treats HTML differently.
  if (request.headers.range === undefined) {
    for (const encoding of preferredAssetEncodings(preferences)) {
      signal.throwIfAborted();
      const file = await asset.openCompressed(encoding);
      if (file) return { encoding, file };
    }
  }
  return preferences.identity === 0 ? null : undefined;
}

function builtAssetOptions({ builtAsset, builtFile }: FileResponseOptions, { contentType, disposition }: FileResponseInput): BuiltAssetOptions | undefined {
  // The application entry document stays on its original representation. An explicitly
  // downloaded non-HTML attachment can share that basename.
  if (builtFile?.name.toLowerCase() === 'index.html' && (disposition !== 'attachment' || isHtmlFile(contentType))) return {};
  if (builtAsset || !builtFile) return builtAsset;
  const { name, contentHash, openCompressed } = builtFile;
  return {
    contentHashed: manifestHashedName(name, contentHash),
    ...(openCompressed && { openCompressed }),
  };
}

function isHtmlFile(contentType: string, name = ''): boolean {
  return /\.html?$/iu.test(name)
    || /^(?:text\/html|application\/xhtml\+xml)(?:\s*;|\s*$)/iu.test(contentType.trim());
}

function manifestHashedName(name: string, contentHash: string | undefined): boolean {
  if (!contentHash || !/^[\w-]{8,128}$/u.test(contentHash)) return false;
  const boundary = name.lastIndexOf('.');
  const stem = name.slice(0, boundary);
  return boundary > 0 && (stem.endsWith(`-${contentHash}`) || stem.endsWith(`.${contentHash}`));
}

function varyAcceptEncoding(response: ServerResponse): string {
  const vary = String(response.getHeader('vary') ?? '');
  if (vary.split(',').some(value => ['*', 'accept-encoding'].includes(value.trim().toLowerCase()))) return vary;
  return vary ? `${vary}, Accept-Encoding` : 'Accept-Encoding';
}

function assetHeaders(input: FileResponseInput, asset: BuiltAssetOptions | undefined, html: boolean): Record<string, string> {
  if (!asset) return {};
  const cache = asset.contentHashed && !html ? 'private, max-age=31536000, immutable' : 'no-store';
  return {
    'cache-control': cache,
    ...(asset.openCompressed && { vary: varyAcceptEncoding(input.response) }),
  };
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
  validateDisposition(disposition);
  const asset = builtAssetOptions(options, input);
  const html = isHtmlFile(contentType, options.builtFile?.name);
  const compressed = await openCompressedAsset(request, asset, signal);
  if (compressed === null) {
    signal.throwIfAborted();
    response.writeHead(406, { ...assetHeaders(input, asset, html), 'cache-control': 'no-store', 'content-length': 0 }).end();
    return;
  }
  try {
    const selected = compressed ? { ...input, file: compressed.file, admittedByteLength: undefined } : input;
    const headers = assetHeaders(input, asset, html);
    if (compressed) headers['content-encoding'] = compressed.encoding;
    await respondWithFile(selected, options, headers, signal);
  } finally {
    await compressed?.file.close();
  }
}

async function respondWithFile(
  input: FileResponseInput, options: FileResponseOptions, representationHeaders: Record<string, string>, signal: AbortSignal,
): Promise<void> {
  const { request, response, file, contentType, contentSecurityPolicy, disposition } = input;
  const size = await regularFileSize(input);
  signal.throwIfAborted();

  const headers: Record<string, string | number> = {
    ...representationHeaders,
    'accept-ranges': 'bytes',
    'content-type': contentType,
    'content-security-policy': contentSecurityPolicy,
    ...(disposition !== undefined && { 'content-disposition': disposition }),
    'x-content-type-options': 'nosniff',
  };
  const range = fileRange(request.headers.range, size, options.invalidRange ?? 'ignore');
  // 416 reports the complete length without streaming any of the representation.
  if (range.kind === 'unsatisfiable') {
    const refusalHeaders = Object.fromEntries(Object.entries(options.rangeRefusalHeaders ?? headers)
      .map(([name, value]) => [name.toLowerCase(), value]));
    if ((options.builtAsset || options.builtFile) && !options.rangeRefusalHeaders) refusalHeaders['cache-control'] = 'no-store';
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
