const epoch = 1420070400000n;

export const isId = value => typeof value === 'string' && /^[1-9]\d{16,19}$/u.test(value);

function replyFrom(message) {
  const referenced = message.referenced_message;
  // A reference from another channel does not establish a valid reply context.
  if (!isId(referenced?.id) || !isId(referenced.author?.id) || referenced.channel_id !== message.channel_id) return undefined;
  return { messageId: referenced.id, userId: referenced.author.id };
}

function isUserMessage(message) {
  // Reject generated messages so an automated sender cannot feed the bot's reply loop.
  return [0, 19].includes(message.type) && !message.author.bot && !message.author.system && !message.webhook_id;
}

function addressedMessage(message) {
  // IDs become route parameters and stable event identifiers in the host.
  return isId(message?.id) && isId(message.channel_id) && isId(message.author?.id);
}

function usableText(text, limit) {
  return typeof text === 'string' && Boolean(text.trim()) && text.length <= limit;
}

export function normalizeMessage(message, channels) {
  if (!addressedMessage(message) || !isUserMessage(message)) return undefined;
  const text = message.content;
  // Only substantive text from configured channels or DMs enters the inbox.
  if (!usableText(text, 512)) return undefined;
  if (message.guild_id && !channels.includes(message.channel_id)) return undefined;
  const replyTo = replyFrom(message);
  return {
    chatId: message.guild_id ? message.channel_id : `dm:${message.channel_id}`,
    userId: message.author.id,
    text,
    ...(replyTo === undefined ? {} : { replyTo }),
    event: { id: message.id, at: Number((BigInt(message.id) >> 22n) + epoch), context: message.id },
  };
}

function channelFor(peer, channels) {
  const chat = peer?.chatId;
  if (typeof chat !== 'string') return undefined;
  const direct = chat.startsWith('dm:');
  const channel = direct ? chat.slice(3) : chat;
  // Host approval is necessary even for a valid target. Keep configured server-channel restrictions here as well.
  if (!isId(channel) || (!direct && !channels.includes(channel))) return undefined;
  return channel;
}

export function targetChannel({ peer, text, context }, channels) {
  if (!isId(peer?.userId) || !usableText(text, 1800)) return undefined;
  if (context !== undefined && !isId(context)) return undefined;
  return channelFor(peer, channels);
}

export function createInbox(now) {
  const queue = [];
  let cursor = 0;
  return {
    push(message) {
      cursor = Math.max(now(), cursor + 1);
      queue.push({ cursor, message });
      // Connected bots may receive data while their host has stopped polling.
      if (queue.length > 200) queue.shift();
    },
    read(acknowledged) {
      // A fresh client can replay unacknowledged events, while a resumed client advances the cursor floor.
      if (Number.isSafeInteger(acknowledged)) {
        cursor = Math.max(cursor, acknowledged);
        const firstNew = queue.findIndex(item => item.cursor > acknowledged);
        queue.splice(0, firstNew < 0 ? queue.length : firstNew);
      }
      return queue.slice(0, 8);
    },
  };
}
