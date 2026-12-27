import { channelId, directId, serviceId, timestamp, userId } from './messages.mjs';
import { createSocketListener } from './socket-listener.mjs';

function validToken(value, pattern) {
  return typeof value === 'string' && pattern.test(value);
}

export class InvalidChannelCredential extends Error {}

function parseCredential(value) {
  try {
    const config = JSON.parse(value);
    if (validToken(config?.appToken, /^xapp-[\w-]{15,500}$/u)
      && validToken(config.botToken, /^xoxb-[\w-]{15,500}$/u)
      && Array.isArray(config.channelIds) && config.channelIds.length <= 32 && config.channelIds.every(channelId)) {
      return config;
    }
  } catch {
    // Never expose a JSON parsing error containing credential bytes.
  }
  throw new InvalidChannelCredential('Enter Socket Mode app and bot tokens and a list of allowed channel IDs.');
}

async function request(fetch, { method, token, signal, body = {} }) {
  const limit = AbortSignal.timeout(8000);
  const response = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, limit]) : limit,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return { status: response.status };
  }
  return { status: response.status, data: await response.json() };
}

function validAccount(data) {
  return data?.ok === true && userId(data.user_id) && serviceId(data.bot_id)
    && serviceId(data.team_id) && data.team_id.startsWith('T');
}

async function account(request, config, signal) {
  const { data } = await request({ method: 'auth.test', token: config.botToken, signal });
  if (!validAccount(data)) throw new Error('Could not verify bot identity.');
  const label = typeof data.user === 'string' && /^[\w .-]{1,80}$/u.test(data.user) ? data.user : data.user_id;
  return { id: data.user_id, team: data.team_id, label };
}

function trustedSocket(url) {
  return url.protocol === 'wss:' && url.hostname.endsWith('.slack.com') && !url.username && !url.password && !url.port && !url.hash;
}

async function socketUrl(request, config, signal) {
  const { data } = await request({ method: 'apps.connections.open', token: config.appToken, signal });
  if (data?.ok !== true || typeof data.url !== 'string') throw new Error('Socket Mode is unavailable.');
  const url = new URL(data.url);
  // The socket ticket is a credential and must only reach the provider's secure hosts.
  if (!trustedSocket(url)) throw new Error('Invalid Socket Mode address.');
  return url.href;
}

const rejected = new Set(['invalid_auth', 'account_inactive', 'token_revoked', 'not_authed', 'missing_scope',
  'channel_not_found', 'not_in_channel', 'is_archived', 'msg_too_long', 'no_text', 'restricted_action', 'thread_not_found']);

function confirmedReceipt(data, channel) {
  return data?.ok === true && data.channel === channel && timestamp(data.ts);
}

function deliveryOutcome(status, data, channel) {
  if (status === 429 || data?.error === 'ratelimited') return { kind: 'confirmed-no-effect' };
  if ([400, 401, 403, 404].includes(status) || rejected.has(data?.error)) return { kind: 'permanent-failure' };
  // A provider receipt must refer to the exact requested destination.
  if (confirmedReceipt(data, channel)) {
    return { kind: 'delivered', messageId: data.ts, confirmation: 'accepted' };
  }
  return { kind: 'uncertain' };
}

function acceptsSend({ peer, text, context }, channels) {
  return userId(peer?.userId) && (directId(peer.chatId) || channels.includes(peer.chatId))
    && typeof text === 'string' && text.trim() && text.length <= 1800
    && (context === undefined || timestamp(context));
}

export function createSlackConnector({
  credential, fetch = globalThis.fetch, connectSocket = url => new WebSocket(url), now = Date.now, schedule, cancel,
}) {
  const config = parseCredential(credential);
  const call = input => request(fetch, input);
  const identity = signal => account(call, config, signal);
  const socket = signal => socketUrl(call, config, signal);
  let listener;

  return {
    async inspect(_args, signal) {
      try {
        const { id, label } = await identity(signal);
        await socket(signal);
        return { id, label };
      } catch {
        // The upstream error can carry tokens or the socket ticket.
        throw new Error('Could not verify the bot and Socket Mode app.');
      }
    },
    receive({ cursor }) {
      listener ??= createSocketListener({ account: identity, socketUrl: socket, channels: config.channelIds,
        connectSocket, now, schedule, cancel });
      return listener.receive(cursor);
    },
    close() {
      listener?.close();
      listener = undefined;
    },
    async deliver(input, signal) {
      if (!acceptsSend(input, config.channelIds)) return { kind: 'permanent-failure' };
      const { peer, text, context } = input;
      try {
        const { status, data } = await call({
          method: 'chat.postMessage', token: config.botToken, signal,
          body: { channel: peer.chatId, text, thread_ts: context, mrkdwn: false, unfurl_links: false, unfurl_media: false },
        });
        return deliveryOutcome(status, data, peer.chatId);
      } catch (error) {
        // Delivery may have succeeded despite a transport interruption.
        let errorClass = 'Error';
        try {
          const name = error?.name;
          if (['AbortError', 'TimeoutError', 'TypeError', 'SyntaxError'].includes(name)) errorClass = name;
        } catch {
          // A thrown value can have an unreadable name. Delivery is still uncertain.
        }
        return { kind: 'uncertain', errorClass };
      }
    },
  };
}
