export const serviceId = value => typeof value === 'string' && /^[A-Z][A-Z0-9]{2,31}$/u.test(value);
export const userId = value => serviceId(value) && /^[UW]/u.test(value);
export const directId = value => serviceId(value) && value.startsWith('D');
export const channelId = value => serviceId(value) && /^[CG]/u.test(value);
export const timestamp = value => typeof value === 'string' && /^\d{9,13}\.\d{6}$/u.test(value);

function authorized(payload, account) {
  return payload?.team_id === account.team && Array.isArray(payload.authorizations)
    && payload.authorizations.some(auth => auth?.user_id === account.id && auth.is_bot === true);
}

function humanMessage(event, account) {
  return event?.type === 'message' && !event.subtype && !event.bot_id && !event.app_id
    && userId(event.user) && event.user !== account.id && timestamp(event.ts);
}

function permittedChannel(event, channels) {
  return (directId(event.channel) && event.channel_type === 'im')
    || (channels.includes(event.channel) && ['channel', 'group'].includes(event.channel_type));
}

function usableText(value) {
  return typeof value === 'string' && value.trim() && value.length <= 512;
}

export function readMessage(payload, account, channels) {
  const event = payload?.event;
  // Trust only the workspace installation and configured direct or channel routes.
  if (!authorized(payload, account) || !humanMessage(event, account) || !permittedChannel(event, channels)) return undefined;
  // Channel automation handles bounded plain text and does not accept rich events.
  if (!usableText(event.text)) return undefined;
  const thread = timestamp(event.thread_ts) ? event.thread_ts : undefined;
  return {
    userId: event.user, chatId: event.channel, text: event.text,
    ...(thread && { replyTo: { userId: account.id, messageId: thread } }),
    event: { id: `${event.channel}:${event.ts}`, at: Math.floor(Number(event.ts) * 1000), context: thread ?? event.ts },
  };
}

export function createInbox(now) {
  let cursor = 0;
  let pending = [];
  return {
    add(message) {
      cursor = Math.max(now(), cursor + 1);
      pending.push({ cursor, message });
      // Keep one bounded queue per registered connection.
      if (pending.length > 200) pending.shift();
    },
    read(ack) {
      if (Number.isSafeInteger(ack)) {
        cursor = Math.max(cursor, ack);
        pending = pending.filter(entry => entry.cursor > ack);
      }
      return pending.slice(0, 8);
    },
  };
}
