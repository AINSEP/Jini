import { decodeText, displayHeader, excerpt, header } from './message.mjs';
import { MailError } from './client.mjs';

function summary(message) {
  const field = name => excerpt(displayHeader(header(message.payload, name)), 200).text;
  return {
    messageId: message.id,
    threadId: message.threadId,
    subject: field('Subject'),
    from: field('From'),
    date: field('Date'),
    unread: message.labelIds?.includes('UNREAD') ?? false,
    snippet: excerpt(message.snippet ?? '', 240).text,
  };
}

/** Return display metadata and the provider's continuation token. */
export async function listMessages(request, { query, limit = 8, pageToken, unread = false }) {
  const page = await request({
    path: 'messages',
    query: { q: query, maxResults: limit, pageToken, labelIds: unread ? ['INBOX', 'UNREAD'] : undefined },
  });
  const messages = await Promise.all((page.messages ?? []).map(async ({ id }) => summary(await request({
    path: 'messages/' + encodeURIComponent(id),
    query: { format: 'metadata', metadataHeaders: ['Subject', 'From', 'Date'] },
  }))));
  return { messages, nextPageToken: page.nextPageToken ?? null };
}

function mayContainBody(payload) {
  return payload && !payload.filename && !/^attachment\b/i.test(header(payload, 'Content-Disposition'));
}

function plainPart(payload) {
  // Mail bodies should never expose text attachments or attached messages.
  if (!mayContainBody(payload)) return;
  if (payload.mimeType === 'text/plain' && payload.body?.data) return payload;
  // Only multipart containers can have inline descendants.
  if (!payload.mimeType?.startsWith('multipart/')) return;
  for (const child of payload.parts ?? []) {
    const match = plainPart(child);
    if (match) return match;
  }
}

function bodyExcerpt({ payload, snippet }) {
  const part = plainPart(payload);
  // Use the provider's safe summary when the message has no inline plain text.
  if (!part) return { ...excerpt(snippet ?? '', 1800), source: 'snippet' };
  const charset = /charset\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(header(part, 'Content-Type'));
  const body = decodeText(Buffer.from(part.body.data, 'base64url'), charset?.[1] ?? charset?.[2]);
  return { ...excerpt(body, 1800), source: 'plain' };
}

function threadMessage(message) {
  const { snippet: _snippet, ...row } = summary(message);
  const { text, source, truncated } = bodyExcerpt(message);
  const field = name => excerpt(displayHeader(header(message.payload, name)), 300).text;
  return { ...row, to: field('To'), cc: field('Cc'), replyTo: field('Reply-To'),
    body: text, bodySource: source, bodyTruncated: truncated };
}

/** Return an ascending page ending just before the supplied cursor, if any. */
export async function readThread(request, { threadId, beforeMessageId, limit = 4 }) {
  const thread = await request({ path: 'threads/' + encodeURIComponent(threadId), query: { format: 'full' } });
  const messages = (thread.messages ?? []).toSorted((a, b) => Number(a.internalDate) - Number(b.internalDate));
  const end = beforeMessageId ? messages.findIndex(message => message.id === beforeMessageId) : messages.length;
  // A replaced or removed cursor cannot reliably identify the preceding page.
  if (end < 0) throw new MailError('The message cursor is no longer in this thread. Read the latest page again.');
  const start = Math.max(0, end - limit);
  return { threadId: thread.id, totalMessages: messages.length, messages: messages.slice(start, end).map(threadMessage),
    nextBeforeMessageId: start > 0 ? messages[start].id : null };
}
