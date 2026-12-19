/** Bind a caller-scoped connection and guarded socket supplied by the host. */
export function createHomeAssistantConnection({ credentials, resolveEndpoint, openSocket }) {
  return async ({ connectionRef, signal }, use) => {
    const base = new URL(await resolveEndpoint({ connectionRef }));
    if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
      throw new Error('The saved automation endpoint is invalid.');
    }
    base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
    base.pathname = `${base.pathname.replace(/\/+$/u, '')}/api/websocket`;
    const timeout = AbortSignal.timeout(20_000);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const token = await credentials.getAccessToken({ connectionRef });
    if (!token) throw new Error('Connect an automation access token first.');
    deadline.throwIfAborted();
    const socket = await openSocket({ url: base.href, signal: deadline });
    return serveConnection(socket, token, deadline, use);
  };
}

async function serveConnection(socket, token, signal, use) {
  const ready = Promise.withResolvers();
  const pending = new Map();
  let serial = 0;
  let failure;
  const fail = () => {
    failure ??= new Error('The automation connection closed or returned invalid data.');
    ready.reject(failure);
    for (const waiter of pending.values()) waiter.reject(failure);
    pending.clear();
  };
  const message = event => {
    try {
      // Bound messages and redact any token accidentally echoed by the upstream connection.
      if (typeof event.data !== 'string' || event.data.length > 16_000_000) throw new Error('Invalid message.');
      const data = JSON.parse(event.data, (_key, value) => typeof value === 'string' ? value.replaceAll(token, '[redacted]') : value);
      if (data.type === 'auth_required') socket.send(JSON.stringify({ type: 'auth', access_token: token }));
      if (data.type === 'auth_ok') ready.resolve();
      if (data.type === 'auth_invalid') fail();
      if (data.type === 'result') receive(pending, data);
    } catch {
      fail();
    }
  };
  socket.addEventListener('message', message);
  socket.addEventListener('close', fail);
  socket.addEventListener('error', fail);
  signal.addEventListener('abort', fail);
  if (signal.aborted) fail();
  try {
    await ready.promise;
    return await use((type, params = {}) => {
      signal.throwIfAborted();
      if (failure) throw failure;
      const id = ++serial;
      const reply = Promise.withResolvers();
      socket.send(JSON.stringify({ ...params, id, type }));
      pending.set(id, reply);
      return reply.promise;
    });
  } finally {
    socket.removeEventListener('message', message);
    socket.removeEventListener('close', fail);
    socket.removeEventListener('error', fail);
    signal.removeEventListener('abort', fail);
    socket.close();
  }
}

function receive(pending, data) {
  const reply = pending.get(data.id);
  if (!reply) return;
  pending.delete(data.id);
  if (data.success === true) {
    reply.resolve(data.result);
    return;
  }
  reply.reject(Object.assign(new Error('The automation service rejected the request.'), { code: 'SERVICE_REJECTED' }));
}
