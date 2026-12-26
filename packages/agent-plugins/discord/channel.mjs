import { clock, openGateway } from './gateway.mjs';
import { isId, targetChannel } from './message.mjs';

function parseCredential(raw) {
  let config;
  try { config = JSON.parse(raw); } catch {
    // Avoid including provider credentials or parsing fragments in local errors.
    throw new Error('Provide bot credentials through the host credential port.');
  }
  const token = config?.botToken;
  if (typeof token !== 'string' || token.length > 256 || !/^[\w-]+\.[\w-]+\.[\w-]+$/u.test(token)) {
    throw new Error('Invalid bot token.');
  }
  const channels = config.channelIds;
  if (!Array.isArray(channels) || channels.length > 32 || !channels.every(isId)) {
    throw new Error('Provide up to 32 allowed channel IDs.');
  }
  return { botToken: token, channelIds: [...new Set(channels)].sort() };
}

function sameConfig(first, second) {
  return first.botToken === second.botToken && first.channelIds.join(',') === second.channelIds.join(',');
}

function bindRequest(fetch) {
  return async function request({ config, path, body, signal }) {
    const timeout = AbortSignal.timeout(8_000);
    const response = await fetch(`https://discord.com/api/v10${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { authorization: `Bot ${config.botToken}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    // Read only a status on errors. Provider bodies can contain sensitive data.
    if (!response.ok) {
      await response.body?.cancel();
      return { status: response.status };
    }
    return { status: response.status, data: await response.json() };
  };
}

function verifiedBot(data) {
  const label = data?.username;
  if (data?.bot === true && isId(data.id) && typeof label === 'string' && label.length > 0 && label.length <= 80) {
    return { id: data.id, label };
  }
  throw new Error('The provider could not verify the bot.');
}

function sendBody(text, context, channel) {
  const body = { content: text, allowed_mentions: { parse: [], replied_user: false }, flags: 4 };
  // Reference the original message only when the caller supplies its validated context ID.
  if (context) body.message_reference = { message_id: context, channel_id: channel, fail_if_not_exists: true };
  return body;
}

function receipt({ status, data }, channel) {
  // Rate limits establish that the provider rejected this attempt before sending it.
  if (status === 429) return { kind: 'confirmed-no-effect' };
  if ([400, 401, 403, 404, 413].includes(status)) return { kind: 'permanent-failure' };
  if (isId(data?.id) && data.channel_id === channel) {
    return { kind: 'delivered', messageId: data.id, confirmation: 'accepted' };
  }
  return { kind: 'uncertain' };
}

function deliveryErrorClass(error) {
  try {
    const name = error?.name;
    if (['AbortError', 'TimeoutError', 'TypeError', 'SyntaxError'].includes(name)) return name;
  } catch {
    // A thrown value can have an unreadable name. Delivery is still uncertain.
  }
  return 'Error';
}

function deliveryInput({ peer, text, context, requestReply }) {
  // Approval and delivery must use the same target and message even if the caller changes its input.
  return Object.freeze({
    peer: Object.freeze({ ...peer }),
    text,
    ...(context === undefined ? {} : { context }),
    ...(requestReply === undefined ? {} : { requestReply }),
  });
}

function bindDelivery({ credentials, approveDelivery, request }) {
  return async (delivery, signal) => {
    const input = deliveryInput(delivery);
    let config;
    try { config = await credentials(); } catch { return { kind: 'permanent-failure' }; }
    const channel = targetChannel(input, config.channelIds);
    if (!channel) return { kind: 'permanent-failure' };

    let approved;
    try { approved = await approveDelivery(input, signal); } catch { return { kind: 'permanent-failure' }; }
    // Approval refusal or cancellation occurred before any I/O that can send a message.
    if (approved !== true || signal?.aborted) return { kind: 'permanent-failure' };

    try {
      const outcome = await request({ config, path: `/channels/${channel}/messages`, signal,
        body: sendBody(input.text, input.context, channel) });
      return receipt(outcome, channel);
    } catch (error) {
      // A transport failure can happen after the provider accepted the message.
      return { kind: 'uncertain', errorClass: deliveryErrorClass(error) };
    }
  };
}

function bindInbox({ credentials, openSocket, timers }) {
  let current;
  let listener;
  let closed = false;

  return {
    async receive({ cursor }, signal) {
      const config = await credentials();
      // A delayed vault resolution must not reopen an adapter the host just shut down.
      if (closed || signal?.aborted) return { updates: [], problem: true };
      // A changed allowlist or credential requires clearing buffered data from the old scope.
      if (!current || !sameConfig(config, current)) {
        listener?.close();
        listener = openGateway({ config, openSocket, timers });
        current = config;
      }
      return listener.receive(cursor);
    },
    close() {
      closed = true;
      listener?.close();
      listener = undefined;
      current = undefined;
    },
  };
}

/** Bind one host-owned channel session. The host supplies a scoped credential reader and write approval. */
export function createDiscordChannel({ readCredential, approveDelivery }, {
  fetch = globalThis.fetch,
  openSocket = url => new WebSocket(url),
  timers = clock,
} = {}) {
  const credentials = async () => parseCredential(await readCredential());
  const request = bindRequest(fetch);
  return {
    ...bindInbox({ credentials, openSocket, timers }),
    async inspect(_input, signal) {
      const config = await credentials();
      try {
        const { data } = await request({ config, path: '/users/@me', signal });
        return verifiedBot(data);
      } catch {
        throw new Error('The provider could not verify the bot.');
      }
    },
    deliver: bindDelivery({ credentials, approveDelivery, request }),
  };
}

export default {
  create({ scope }) {
    return { bind: ({ readCredential, approveDelivery }, options) => createDiscordChannel({
      readCredential: () => readCredential({ scope }),
      approveDelivery: (input, signal) => approveDelivery({ scope, input, signal }),
    }, options) };
  },
};
