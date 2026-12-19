import { readInboundMessage } from './message.mjs';

const maxBytes = 128 * 1024;

export async function withInbox({ createClient, config, signal }, work) {
  const timeout = AbortSignal.timeout(15_000);
  // Keep a bound even in hosts that omit a per-call cancellation signal.
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  deadline.throwIfAborted();
  const client = createClient({
    ...config.imap,
    secure: true,
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 6_000,
    greetingTimeout: 5_000,
    socketTimeout: 10_000,
  });
  // Driver errors may carry account details. The pending operation reports a fixed error instead.
  client.on('error', () => {});
  const close = () => client.close();
  deadline.addEventListener('abort', close, { once: true });
  try {
    await client.connect();
    deadline.throwIfAborted();
    const lock = await client.getMailboxLock('INBOX', { readOnly: true });
    try {
      return await work(client, deadline);
    } finally {
      lock.release();
    }
  } finally {
    deadline.removeEventListener('abort', close);
    close();
  }
}

function checkpointFor(mailbox, cursor) {
  // A missing UID epoch means reads cannot be resumed safely.
  if (!mailbox || typeof mailbox.uidValidity !== 'bigint' || !Number.isSafeInteger(mailbox.uidNext)) {
    throw new Error('The inbox did not return a UID checkpoint.');
  }
  const epoch = String(mailbox.uidValidity);
  const [previousEpoch, previousUid] = (cursor ?? '').split(':');
  const last = mailbox.uidNext - 1;
  const uid = Number(previousUid);
  // A rebuilt inbox can reuse UID numbers. Old acknowledgements apply only within the same epoch.
  const first = previousEpoch === epoch && Number.isSafeInteger(uid) ? Math.min(uid, last) + 1 : 1;
  return { epoch, first, last };
}

async function recentUids({ client, first, last, now }) {
  // An empty numeric range would be reversed by an IMAP server.
  if (first > last) return [];
  const since = new Date(now - 24 * 60 * 60_000);
  const result = await client.search({ uid: first + ':' + last, since }, { uid: true });
  if (!Array.isArray(result)) throw new Error('Could not search the inbox.');
  return [...new Set(result.filter(uid => Number.isSafeInteger(uid) && uid >= first && uid <= last))]
    .sort((a, b) => a - b).slice(-64);
}

function isComplete(item) {
  return Buffer.isBuffer(item.source) && Number.isSafeInteger(item.size) &&
    item.size <= maxBytes && item.source.length === item.size;
}

async function readBatch({ client, batch, deadline, config, epoch, parseMime, now }) {
  // Do not issue FETCH with an empty sequence set.
  if (!batch.length) return [];
  const options = { uid: true, size: true, internalDate: true, source: { start: 0, maxLength: maxBytes } };
  const messages = new Map();
  for await (const item of client.fetch(batch, options, { uid: true })) {
    deadline.throwIfAborted();
    // A partial MIME payload or an unexpected UID cannot be used as a channel message.
    if (!batch.includes(item.uid) || !isComplete(item)) continue;
    try {
      const message = await readInboundMessage({ item, config, parseMime, now });
      if (message) messages.set(item.uid, { cursor: epoch + ':' + item.uid, message });
    } catch {
      // Malformed MIME must not block later authenticated messages in the requested batch.
      continue;
    }
  }
  return batch.filter(uid => messages.has(uid)).map(uid => messages.get(uid));
}

export async function readEmailInbox({ client, deadline, config, cursor, parseMime, now }) {
  const { epoch, first, last } = checkpointFor(client.mailbox, cursor);
  const uids = await recentUids({ client, first, last, now });
  const batch = uids.slice(0, 8);
  const updates = await readBatch({ client, batch, deadline, config, epoch, parseMime, now });
  deadline.throwIfAborted();
  // An acknowledgement may advance past filtered messages, but never past later unscanned messages.
  const scanned = uids.length > batch.length ? batch.at(-1) : last;
  return { updates, checkpoint: epoch + ':' + scanned, problem: false };
}

export function validCursor(cursor) {
  return cursor === undefined || (typeof cursor === 'string' && /^\d{1,20}:\d{1,10}$/u.test(cursor));
}
