import { createReadStream, read } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { validateHeaderValue, type IncomingMessage, type ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { bindNodeResponseLifetime } from './node-response-lifetime.js';
import { parseRangeHeader } from './range.js';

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

async function respond(input: {
  request: IncomingMessage; response: ServerResponse; file: FileHandle;
  contentType: string; contentSecurityPolicy: string; disposition: 'inline' | 'attachment';
}, invalidRange: 'ignore' | 'reject', signal: AbortSignal): Promise<void> {
  const { request, response, file, contentType, contentSecurityPolicy, disposition } = input;
  signal.throwIfAborted();

  // Reject unsupported methods before consulting the file metadata.
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { allow: 'GET, HEAD', 'content-length': 0 }).end();
    return;
  }

  validateFileHeader('content-type', contentType);
  validateFileHeader('content-security-policy', contentSecurityPolicy);
  // Guard JS callers too: the host supplies one of two dispositions, with no parameters.
  if (disposition !== 'inline' && disposition !== 'attachment') throw new TypeError('Invalid file disposition');
  const stat = await file.stat();
  // Only regular files have a meaningful and safely representable byte range here.
  if (!stat.isFile() || !Number.isSafeInteger(stat.size) || stat.size < 0) {
    throw new TypeError('Expected a regular file with a safe byte length');
  }
  signal.throwIfAborted();

  const headers: Record<string, string | number> = {
    'accept-ranges': 'bytes',
    'content-type': contentType,
    'content-security-policy': contentSecurityPolicy,
    'content-disposition': disposition,
    'x-content-type-options': 'nosniff',
  };
  const range = fileRange(request.headers.range, stat.size, invalidRange);
  // 416 reports the complete length without streaming any of the representation.
  if (range.kind === 'unsatisfiable') {
    response.writeHead(416, { ...headers, 'content-range': `bytes */${stat.size}`, 'content-length': 0 }).end();
    return;
  }

  await sendRepresentation({ file, request, response, size: stat.size, range, headers, signal });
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
export async function sendFileResponse(input: {
  request: IncomingMessage;
  response: ServerResponse;
  file: FileHandle;
  contentType: string;
  contentSecurityPolicy: string;
  disposition: 'inline' | 'attachment';
}, { invalidRange = 'ignore', signal }: { invalidRange?: 'ignore' | 'reject'; signal?: AbortSignal } = {}): Promise<void> {
  try {
    const lifetime = bindNodeResponseLifetime({ out: input.response });
    try {
      const combined = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
      await respond(input, invalidRange, combined);
    } finally {
      lifetime.dispose();
    }
  } finally {
    await input.file.close();
  }
}
