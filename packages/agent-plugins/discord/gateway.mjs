import { createInbox, normalizeMessage } from './message.mjs';

const defaultGateway = 'wss://gateway.discord.gg';
const fatal = new Set([4004, 4010, 4011, 4012, 4013, 4014]);
const invalidate = new Set([4007, 4009]);

function resumeOrigin(value) {
  try {
    const url = new URL(value);
    // Resume frames carry the credential. Constrain their destination to the gateway's DNS zone.
    if (url.protocol !== 'wss:' || !url.hostname.endsWith('.discord.gg')) return defaultGateway;
    if (url.username || url.password || url.port || url.search || url.hash) return defaultGateway;
    return url.origin;
  } catch {
    return defaultGateway;
  }
}

function parseFrame(data) {
  // A malformed or oversized provider frame cannot invalidate an otherwise usable session.
  if (typeof data !== 'string' || data.length > 2_000_000) return undefined;
  try { return JSON.parse(data); } catch { return undefined; }
}

function dispatch({ t, d, s }, config, state, inbox, ready) {
  if (Number.isSafeInteger(s)) state.sequence = s;
  // Retain a provider session ID only after the first successful handshake.
  if (t === 'READY' && typeof d?.session_id === 'string') {
    state.session = { id: d.session_id, origin: resumeOrigin(d.resume_gateway_url) };
  }
  if (t === 'READY' || t === 'RESUMED') ready();
  if (t !== 'MESSAGE_CREATE') return;
  const message = normalizeMessage(d, config.channelIds);
  if (message) inbox.push(message);
}

function connectSocket({ ws, state, config, inbox, timers, onReady, onClose }) {
  let heartbeatStart;
  let heartbeatTimer;
  let acknowledged = true;
  const reconnect = () => ws.close(4000);
  const deadline = timers.setTimeout(reconnect, 15_000);

  function send(op, d) {
    // An event queued before closure may reach a socket that can no longer send.
    if (ws.readyState === 1) ws.send(JSON.stringify({ op, d }));
  }

  function heartbeat() {
    send(1, state.sequence);
    acknowledged = false;
  }

  function handshake(interval) {
    // Refuse invalid intervals and repeated hellos before starting timers or transmitting credentials.
    if (!Number.isFinite(interval) || interval < 1_000 || interval > 120_000 || heartbeatStart !== undefined) return reconnect();
    heartbeatStart = timers.setTimeout(() => {
      heartbeat();
      heartbeatTimer = timers.setInterval(() => acknowledged ? heartbeat() : reconnect(), interval);
    }, Math.floor(timers.random() * interval));
    if (state.session && state.sequence !== null) {
      send(6, { token: config.botToken, session_id: state.session.id, seq: state.sequence });
      return;
    }
    state.lastIdentify = timers.now();
    const intents = 4096 | (config.channelIds.length ? 1 | 512 | 32768 : 0);
    send(2, { token: config.botToken, intents, properties: { os: process.platform, browser: 'agent gateway', device: 'agent gateway' } });
  }

  function ready() {
    timers.clearTimeout(deadline);
    onReady();
  }

  function handle({ data }) {
    const frame = parseFrame(data);
    switch (frame?.op) {
      case 0: dispatch(frame, config, state, inbox, ready); break;
      case 1: heartbeat(); break;
      case 7: reconnect(); break;
      case 9:
        // A non-resumable session requires a fresh identify after the provider rate limit.
        if (frame.d !== true) resetSession(state);
        reconnect();
        break;
      case 10: handshake(frame.d?.heartbeat_interval); break;
      case 11: acknowledged = true; break;
    }
  }

  ws.addEventListener('message', handle);
  ws.addEventListener('error', reconnect, { once: true });
  ws.addEventListener('close', ({ code }) => {
    ws.removeEventListener('message', handle);
    timers.clearTimeout(deadline);
    timers.clearTimeout(heartbeatStart);
    timers.clearInterval(heartbeatTimer);
    onClose(code);
  }, { once: true });
}

function resetSession(state) {
  state.session = undefined;
  state.sequence = null;
}

export const clock = { now: Date.now, random: Math.random, setTimeout, clearTimeout, setInterval, clearInterval };

export function openGateway({ config, openSocket, timers }) {
  const inbox = createInbox(timers.now);
  const state = { session: undefined, sequence: null, lastIdentify: 0 };
  let socket;
  let retryTimer;
  let stopped = false;
  let ready = false;
  let delay = 1_000;

  function retry() {
    // Shutdown and host credential rotation must not start a new socket.
    if (stopped) return;
    const wait = state.session ? delay : Math.max(delay, state.lastIdentify + 5_000 - timers.now());
    retryTimer = timers.setTimeout(connect, wait);
    delay = Math.min(delay * 2, 30_000);
  }

  function onReady() {
    ready = true;
    delay = 1_000;
  }

  function onClose(code) {
    ready = false;
    // Invalidated sessions can reconnect with a fresh identify. Fatal account failures require host intervention.
    if (invalidate.has(code)) resetSession(state);
    if (!fatal.has(code)) retry();
  }

  function connect() {
    try {
      socket = openSocket(`${state.session?.origin ?? defaultGateway}/?v=10&encoding=json`);
    } catch {
      retry();
      return;
    }
    connectSocket({ ws: socket, state, config, inbox, timers, onReady, onClose });
  }

  connect();
  return {
    receive: cursor => ({ updates: inbox.read(cursor), problem: !ready }),
    close() {
      stopped = true;
      timers.clearTimeout(retryTimer);
      socket?.close();
    },
  };
}
