import { createInterface } from 'node:readline';

const protocolVersion = '2025-06-18';

export function serve(tools) {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const active = new Map();
  const send = (id, payload) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...payload }) + '\n');
  const reply = (id, result) => send(id, { result });

  function dispatch({ id, method, params }) {
    switch (method) {
      case 'initialize':
        return reply(id, {
          protocolVersion: params?.protocolVersion ?? protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'higgsfield-media', version: '1.2.1' },
        });
      case 'ping':
        return reply(id, {});
      case 'tools/list':
        return reply(id, { tools: Object.entries(tools).map(([name, { run, ...tool }]) => ({ name, ...tool })) });
      case 'tools/call':
        return invoke(id, params);
      default:
        return send(id, { error: { code: -32601, message: 'Unknown method.' } });
    }
  }

  async function invoke(id, params) {
    // Reject inherited object properties and duplicate in-flight IDs.
    if (!Object.hasOwn(tools, params?.name) || active.has(id)) {
      return send(id, { error: { code: -32602, message: 'Invalid tool call.' } });
    }
    const controller = new AbortController();
    active.set(id, controller);
    try {
      const result = await tools[params.name].run(params.arguments ?? {}, controller.signal);
      reply(id, { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result });
    } catch {
      // The upstream error may include credentials or request arguments.
      reply(id, { isError: true, content: [{ type: 'text', text: 'The Higgsfield request did not complete.' }] });
    } finally {
      active.delete(id);
    }
  }

  input.on('close', () => { for (const controller of active.values()) controller.abort(); });
  input.on('line', (line) => {
    const request = parseFrame(line, send);
    if (!request) return;
    // Cancellations refer to the ID of an earlier call and carry no new request ID.
    if (request.method === 'notifications/cancelled') return active.get(request.params?.requestId)?.abort();
    // Notifications, including notifications/initialized, do not receive replies.
    if (request.id === undefined) return;
    void dispatch(request);
  });
}

function parseFrame(line, send) {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    // An unparseable frame has no request ID to correlate.
    send(null, { error: { code: -32700, message: 'Invalid JSON.' } });
    return;
  }
  // Each stdio line must carry a JSON-RPC object.
  if (request?.jsonrpc !== '2.0') {
    send(null, { error: { code: -32600, message: 'Invalid request.' } });
    return;
  }
  return request;
}
