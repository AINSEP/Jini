const version = '2025-03-26';
const visibleAscii = /^[\x21-\x7e]{1,512}$/u;
const maxResponseBytes = 4 * 1024 * 1024;

export class SignInRequired extends Error {}

function matchingResult(frame, id) {
  // Streams may contain notifications before the requested response.
  if (frame?.id !== id) return undefined;
  // A JSON-RPC error is independent of the HTTP status.
  if (!Object.hasOwn(frame, 'result')) throw new Error('Upstream MCP request failed.');
  return frame.result;
}

function sseResult(record, id) {
  const data = record.split(/\r\n|\r|\n/u)
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).replace(/^ /u, '')).join('\n');
  return data ? matchingResult(JSON.parse(data), id) : undefined;
}

function createSseReader(id) {
  let pending = '';
  return (chunk) => {
    pending += chunk;
    const records = pending.split(/\r\n\r\n|\r\n\n|\n\r\n|\n\n|\r\r/u);
    pending = records.pop();
    for (const record of records) {
      const result = sseResult(record, id);
      // Finish at the correlated reply even if the server keeps the stream open.
      if (result !== undefined) return result;
    }
  };
}

async function readResult(response, id) {
  const stream = response.body.getReader();
  const decoder = new TextDecoder();
  const parseEvent = response.headers.get('content-type')?.startsWith('text/event-stream') ? createSseReader(id) : undefined;
  let bytes = 0;
  let json = '';
  try {
    while (true) {
      const { value, done } = await stream.read();
      // At EOF, flush the decoder and allow the final SSE record to terminate.
      if (done) return parseEvent ? parseEvent(decoder.decode() + '\n\n') : matchingResult(JSON.parse(json + decoder.decode()), id);
      bytes += value.byteLength;
      // Bound both buffered JSON and streams that never send the matching reply.
      if (bytes > maxResponseBytes) throw new Error('Upstream MCP response too large.');
      const chunk = decoder.decode(value, { stream: true });
      const result = parseEvent?.(chunk);
      // Leave the loop as soon as an SSE response completes.
      if (result !== undefined) return result;
      // The SSE reader keeps its own pending record.
      if (!parseEvent) json += chunk;
    }
  } finally {
    void stream.cancel().catch(() => {});
  }
}

export function createHttpSession({ endpoint, credential, signal }) {
  let protocolVersion = version;
  let sessionId;
  let nextId = 0;
  const headers = () => ({
    authorization: `Bearer ${credential}`,
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
    'mcp-protocol-version': protocolVersion,
    ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
  });

  async function post(frame) {
    const response = await fetch(endpoint, {
      method: 'POST', headers: headers(), body: JSON.stringify({ jsonrpc: '2.0', ...frame }),
      // A redirect must never send the bearer credential to another endpoint.
      redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
    });
    const issuedId = response.headers.get('mcp-session-id');
    // Only successful, bounded session IDs can become request headers.
    if (response.ok && visibleAscii.test(issuedId ?? '')) sessionId = issuedId;
    // Notifications have no JSON-RPC result, and error bodies may include credentials.
    if (!response.ok || frame.id === undefined) await response.body?.cancel();
    if (response.status === 401) throw new SignInRequired();
    if (!response.ok) throw new Error('Upstream MCP request failed.');
    // Only calls with IDs have a correlated response to decode.
    if (frame.id !== undefined) return readResult(response, frame.id);
  }

  const request = (method, params) => post({ id: ++nextId, method, params });
  return {
    request,
    async initialize() {
      const result = await request('initialize', {
        protocolVersion, capabilities: {}, clientInfo: { name: 'higgsfield-media', version: '1.2.1' },
      });
      // Send the server's negotiated protocol version on subsequent requests.
      if (!/^\d{4}-\d{2}-\d{2}$/u.test(result?.protocolVersion)) throw new Error('Invalid upstream protocol version.');
      protocolVersion = result.protocolVersion;
      await post({ method: 'notifications/initialized' });
    },
    async close() {
      // Stateless servers do not require DELETE. Stateful cleanup is best effort.
      if (!sessionId) return;
      try {
        const response = await fetch(endpoint, {
          method: 'DELETE', headers: headers(), redirect: 'error', signal: AbortSignal.timeout(1_000),
        });
        await response.body?.cancel();
      } catch {
        // A failed cleanup must never replace the tool result.
      }
    },
  };
}
