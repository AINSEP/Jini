const voiceId = /^[A-Za-z0-9_-]{1,128}$/u;

export function providerId(value) {
  return Number.isSafeInteger(value) && value > 0 ? String(value) : undefined;
}

function sentAt(seconds) {
  const time = seconds * 1000;
  return Number.isSafeInteger(seconds) && Number.isSafeInteger(time) && time > 0 ? time : undefined;
}

function replyAddress(message) {
  const messageId = providerId(message?.message_id);
  const userId = providerId(message?.from?.id);
  return messageId && userId ? { messageId, userId } : undefined;
}

export function isVoiceId(value) {
  return typeof value === 'string' && voiceId.test(value);
}

function privatePeer(message) {
  const chatId = providerId(message.chat?.id);
  const userId = providerId(message.from?.id);
  // Only a real private sender can originate pairing, tasks, or review replies.
  if (message.chat?.type !== 'private' || !chatId || chatId !== userId || message.from?.is_bot !== false) return undefined;
  return { chatId, userId };
}

function directMessage(message) {
  return !message.sender_chat && !message.forward_origin && !message.via_bot;
}

function privateMessage(message, at) {
  const peer = privatePeer(message);
  // Forwarded or indirect messages do not prove the paired sender authored them.
  if (!peer || !directMessage(message)) return undefined;
  // Voice messages carry a file reference instead of a text body.
  if (isVoiceId(message.voice?.file_id) && at) return { ...peer, text: '', voice: { id: message.voice.file_id, at } };
  const { text } = message;
  // The channel contract caps input before it reaches pairing or task logic.
  if (typeof text !== 'string' || !text.trim() || text.length > 512) return undefined;
  return { ...peer, text, replyTo: replyAddress(message.reply_to_message) };
}

function parseUpdate(update) {
  // Every update, including ignored content, needs a valid cursor for acknowledgement.
  if (!providerId(update?.update_id)) throw new Error('The bot returned an invalid update cursor.');
  const at = sentAt(update.message?.date);
  return { cursor: update.update_id, at, message: update.message ? privateMessage(update.message, at) : undefined };
}

export function parseUpdates(values, cursor) {
  // Reject oversized responses instead of dropping updates by truncating them.
  if (!Array.isArray(values) || values.length > 50) throw new Error('The bot returned an invalid update batch.');
  const updates = new Map();
  for (const value of values) {
    const parsed = parseUpdate(value);
    // Replayed cursors are already acknowledged, while duplicates within this batch coalesce.
    if (cursor === undefined || parsed.cursor > cursor) updates.set(parsed.cursor, parsed);
  }
  return [...updates.values()].sort((a, b) => a.cursor - b.cursor);
}
