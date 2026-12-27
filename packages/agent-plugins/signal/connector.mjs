const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const phone = value => typeof value === 'string' && /^\+[1-9]\d{6,14}$/u.test(value);
const accountId = value => typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(value);
const stamp = value => Number.isSafeInteger(value) && value > 0;

function endpoint(value) {
  const url = new URL(value);
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && loopback.has(url.hostname));
  // Plain HTTP is supported only for a locally hosted bridge.
  if (!secure || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Invalid bridge endpoint');
  }
  return url.origin;
}

function validBearer(value) {
  return typeof value === 'string' && /^[\w.~+/=-]{1,2048}$/u.test(value);
}

export class InvalidChannelCredential extends Error {}

export function parseCredential(value) {
  try {
    const { baseUrl, number, bearerToken } = JSON.parse(value);
    // Refuse malformed account and header values before making a request.
    if (!phone(number) && !accountId(number)) throw new Error('Invalid account');
    if (bearerToken !== undefined && !validBearer(bearerToken)) throw new Error('Invalid token');
    return { origin: endpoint(baseUrl), number: number.toLowerCase(), bearerToken };
  } catch {
    // A URL parser may include the supplied credential in its error.
    throw new InvalidChannelCredential('Enter a valid bridge origin and linked account credential.');
  }
}

async function callBridge(fetch, config, { path, signal, body }) {
  const headers = new Headers();
  if (config.bearerToken) headers.set('authorization', `Bearer ${config.bearerToken}`);
  if (body) headers.set('content-type', 'application/json');
  const deadline = AbortSignal.timeout(12_000);
  const response = await fetch(config.origin + path, {
    method: body ? 'POST' : 'GET', headers, redirect: 'error',
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    body: body && JSON.stringify(body),
  });
  // Delivery needs the HTTP status even when the body is an error page.
  if (!response.ok) {
    await response.body?.cancel();
    return { status: response.status };
  }
  return { status: response.status, data: await response.json() };
}

function accountMatches(account, number) {
  return account?.number === number || (accountId(account?.aci) && account.aci.toLowerCase() === number);
}

async function linkedAccount(call, number, signal) {
  const { data } = await call({ path: '/v1/accounts', signal });
  const match = Array.isArray(data) && data.find(account => accountMatches(account, number));
  // An account configured in the host must also be registered on this bridge.
  if (!match) throw new Error('Linked account is unavailable.');
  const id = accountId(match.aci) ? match.aci.toLowerCase() : number;
  return { id, label: phone(match.number) ? match.number : id };
}

function replyAddress(quote, account) {
  const author = accountId(quote?.authorUuid) ? quote.authorUuid.toLowerCase() : quote?.authorNumber ?? quote?.author;
  // Only quotes of a message sent by this linked account can correlate a reply.
  if (!stamp(quote?.id) || ![account.id, account.label].includes(author)) return undefined;
  return { messageId: String(quote.id), userId: account.id };
}

function senderFor(envelope, account) {
  const sender = accountId(envelope?.sourceUuid) ? envelope.sourceUuid.toLowerCase() : envelope?.sourceNumber;
  // Ignore self-sends, including when the bridge returns another identifier for the same account.
  if (sender === account.id || envelope?.sourceNumber === account.label) return undefined;
  return accountId(sender) || phone(sender) ? sender : undefined;
}

function directText(data) {
  return data && !data.groupInfo && !data.groupV2 && stamp(data.timestamp) &&
    typeof data.message === 'string' && data.message.trim() && data.message.length <= 512;
}

function inbound(entry, account) {
  const envelope = entry?.envelope;
  const sender = senderFor(envelope, account);
  const data = envelope?.dataMessage;
  // Host pairing is scoped to direct text messages from identifiable peers.
  if (!sender || !directText(data)) return undefined;
  const replyTo = replyAddress(data.quote, account);
  return {
    chatId: sender, userId: sender, text: data.message,
    ...(replyTo && { replyTo }),
    event: { id: `${sender}:${data.timestamp}`, at: data.timestamp },
  };
}

function createInbox(now) {
  let cursor = 0;
  let queued = [];
  return {
    push(message) {
      cursor = Math.max(now(), cursor + 1);
      queued.push({ cursor, message });
      // Cap retained messages when the host has stopped acknowledging.
      if (queued.length > 200) queued.shift();
    },
    read(acknowledged) {
      if (Number.isSafeInteger(acknowledged)) {
        cursor = Math.max(cursor, acknowledged);
        queued = queued.filter(item => item.cursor > acknowledged);
      }
      return queued.slice(0, 8);
    },
  };
}

function validDelivery(peer, text) {
  return (phone(peer?.chatId) || accountId(peer?.chatId)) && peer.userId === peer.chatId
    && typeof text === 'string' && text.trim() && text.length <= 1800;
}

function receipt({ status, data }) {
  if (status === 429) return { kind: 'confirmed-no-effect' };
  if ([401, 403, 404].includes(status)) return { kind: 'permanent-failure' };
  const item = Array.isArray(data) && data.length === 1 ? data[0] : data;
  // Only an accepted response with a real timestamp can be correlated with later replies.
  if (status !== 201 || typeof item?.timestamp !== 'string' || !/^[1-9]\d{8,15}$/u.test(item.timestamp)) {
    return { kind: 'uncertain' };
  }
  return { kind: 'delivered', messageId: item.timestamp, confirmation: 'accepted' };
}

/** Keep one adapter per authorized connection so its cursor and polling state stay isolated. */
export function createSignalConnector({ credential, fetch = globalThis.fetch, now = Date.now }) {
  const config = parseCredential(credential);
  const call = input => callBridge(fetch, config, input);
  const inbox = createInbox(now);
  let account;
  let nextPoll = 0;
  let polling;
  let problem = false;

  async function poll(signal) {
    try {
      account ??= await linkedAccount(call, config.number, signal);
      const query = 'timeout=1&max_messages=8&ignore_attachments=true&ignore_stories=true&ignore_avatars=true&ignore_stickers=true';
      const { data } = await call({ path: `/v1/receive/${encodeURIComponent(config.number)}?${query}`, signal });
      // Oversized and malformed batches violate the bridge's requested response contract.
      if (!Array.isArray(data) || data.length > 8) throw new Error('Invalid receive response');
      for (const entry of data) {
        const message = inbound(entry, account);
        if (message) inbox.push(message);
      }
      problem = false;
    } catch {
      // Rediscover the account after bridge failures because it may have been relinked.
      account = undefined;
      problem = true;
    } finally {
      nextPoll = now() + (problem ? 8_000 : 2_000);
    }
  }

  async function receive({ cursor }, signal) {
    const updates = inbox.read(cursor);
    // Serve the unacknowledged batch before another destructive bridge poll.
    if (updates.length || now() < nextPoll) return { updates, problem };
    polling ??= poll(signal).finally(() => { polling = undefined; });
    await polling;
    return { updates: inbox.read(cursor), problem };
  }

  async function inspect(_args, signal) {
    try {
      const { data } = await call({ path: '/v1/about', signal });
      // JSON-RPC modes need a different receive transport.
      if (['normal', 'native'].includes(data?.mode)) return await linkedAccount(call, config.number, signal);
    } catch {
      // Bridge errors may include credentials and are replaced below.
    }
    throw new Error('Could not verify a linked account in normal or native mode.');
  }

  async function deliver({ peer, text }, signal) {
    if (!validDelivery(peer, text)) return { kind: 'permanent-failure' };
    try {
      return receipt(await call({
        path: '/v2/send', signal, body: {
          number: config.number, recipients: [peer.chatId], message: text, text_mode: 'normal', notify_self: false,
        },
      }));
    } catch (error) {
      // A transport failure cannot establish whether the bridge accepted a send.
      let errorClass = 'Error';
      try {
        const name = error?.name;
        if (['AbortError', 'TimeoutError', 'TypeError', 'SyntaxError'].includes(name)) errorClass = name;
      } catch {
        // A thrown value can have an unreadable name. Delivery is still uncertain.
      }
      return { kind: 'uncertain', errorClass };
    }
  }

  return { inspect, receive, deliver };
}
