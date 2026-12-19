import { createInbox, readMessage } from './messages.mjs';

function parseFrame(data) {
  // Socket Mode frames are text. Discard malformed or oversized frames without disconnecting.
  if (typeof data !== 'string' || data.length > 1_000_000) return undefined;
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

export function createSocketListener({ account, socketUrl, channels, connectSocket, now, schedule = setTimeout, cancel = clearTimeout }) {
  const inbox = createInbox(now);
  const lifetime = new AbortController();
  let ready = false;
  let socket;
  let retryTimer;
  let helloTimer;
  let delay = 1000;

  function retry() {
    if (lifetime.signal.aborted) return;
    retryTimer = schedule(() => void connect(), delay);
    delay = Math.min(delay * 2, 30_000);
  }

  function receiveFrame(ws, identity, raw) {
    if (lifetime.signal.aborted) return;
    const frame = parseFrame(raw);
    // Provider control frames establish readiness or request reconnect.
    if (frame?.type === 'hello') {
      cancel(helloTimer);
      ready = true;
      delay = 1000;
    }
    if (frame?.type === 'disconnect') ws.close();
    if (frame?.type === 'events_api') {
      const message = readMessage(frame.payload, identity, channels);
      if (message) inbox.add(message);
    }
    acknowledge(ws, frame?.envelope_id);
  }

  async function connect() {
    try {
      const identity = await account(lifetime.signal);
      const url = await socketUrl(lifetime.signal);
      lifetime.signal.throwIfAborted();
      const ws = connectSocket(url);
      socket = ws;
      helloTimer = schedule(() => ws.close(), 12_000);
      ws.addEventListener('message', event => receiveFrame(ws, identity, event.data));
      ws.addEventListener('error', () => ws.close(), { once: true });
      ws.addEventListener('close', () => {
        cancel(helloTimer);
        ready = false;
        retry();
      }, { once: true });
    } catch {
      retry();
    }
  }

  void connect();
  return {
    receive: cursor => ({ updates: inbox.read(cursor), problem: !ready }),
    close() {
      lifetime.abort();
      cancel(helloTimer);
      cancel(retryTimer);
      socket?.close();
      ready = false;
    },
  };
}

function acknowledge(ws, id) {
  // Acknowledge valid envelopes even when their messages are not admissible.
  if (typeof id === 'string' && id.length <= 128 && ws.readyState === 1) {
    ws.send(JSON.stringify({ envelope_id: id }));
  }
}
