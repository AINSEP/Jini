import { createHash } from 'node:crypto';
import { hasAlignedDmarc } from './authentication.mjs';
import { mailboxAddress } from './credential.mjs';

const identifier = /^<[a-z0-9.!#$%&'*+\/=?^_\x60{|}~-]+@[a-z0-9.-]+>$/iu;
const isMessageId = value => typeof value === 'string' && value.length <= 180 && identifier.test(value);

function headerLine(headers, line) {
  const colon = line.indexOf(':');
  // MIME parsing decides what to do with malformed lines. They do not count as headers.
  if (colon <= 0) return;
  const key = line.slice(0, colon).trim().toLowerCase();
  const value = line.slice(colon + 1).trim();
  const values = headers.get(key) ?? [];
  values.push(value);
  headers.set(key, values);
}

function topHeaders(source) {
  const headers = new Map();
  const separator = /\r?\n\r?\n/u.exec(source.subarray(0, 32_773).toString('latin1'));
  // Bound the header scan and read only the first MIME header block.
  if (!separator || separator.index > 32_768) return headers;
  const block = source.subarray(0, separator.index).toString('latin1').replace(/\r?\n[ \t]+/gu, ' ');
  for (const line of block.split(/\r?\n/u)) headerLine(headers, line);
  return headers;
}

function isNewDirectMail(headers) {
  const automatic = headers.get('auto-submitted');
  // List traffic and automation bounces can create loops. Duplicate sender or IDs are ambiguous.
  return headers.get('from')?.length === 1 && headers.get('message-id')?.length === 1 &&
    !headers.has('list-id') && (!automatic || (automatic.length === 1 && automatic[0].toLowerCase() === 'no'));
}

function messageText(mail) {
  const title = (mail.subject ?? '').trim();
  // Pairing is supported even when the sender omits a message body.
  if (/^\/pair [a-f0-9]{32}$/u.test(title)) return title;
  return (mail.text ?? '').replace(/\r\n/gu, '\n')
    .split(/^>|^On [^\n]{1,300} wrote:\s*$|^-----Original Message-----\s*$|^-- $/mu, 1)[0].trim();
}

function cleanSubject(value) {
  return typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 150) : '';
}

function replyReference(mail, address) {
  // The host requires bounded provider message IDs for matching incoming replies.
  if (isMessageId(mail.inReplyTo) && mail.inReplyTo.length <= 128) {
    return { replyTo: { userId: address, messageId: mail.inReplyTo } };
  }
  return {};
}

function senderAddress(mail) {
  return mail.from?.value?.length === 1 ? mailboxAddress(mail.from.value[0].address) : undefined;
}

function recentDelivery(value, now) {
  const at = new Date(value).getTime();
  // A sender-controlled Date header cannot establish freshness.
  return Number.isSafeInteger(at) && at >= now - 5 * 60_000 && at <= now + 60_000 ? at : undefined;
}

function incomingId(headers) {
  // Validate multiplicity first so the selected message ID cannot be ambiguous.
  if (!isNewDirectMail(headers)) return undefined;
  const id = headers.get('message-id')[0];
  return isMessageId(id) ? id : undefined;
}

export async function readInboundMessage({ item, config, parseMime, now }) {
  const at = recentDelivery(item.internalDate, now);
  if (at === undefined) return undefined;
  const headers = topHeaders(item.source);
  const id = incomingId(headers);
  if (!id) return undefined;
  const parsed = await parseMime(item.source, { skipTextToHtml: true, skipImageLinks: true });
  const sender = senderAddress(parsed);
  if (!sender || sender === config.address) return undefined;
  if (!hasAlignedDmarc(headers.get('authentication-results')?.[0], config.authservId, sender.split('@')[1])) return undefined;
  const text = messageText(parsed);
  if (!text || text.length > 512) return undefined;
  const references = [parsed.references].flat().filter(isMessageId).slice(-2);
  return {
    chatId: sender,
    userId: sender,
    text,
    ...replyReference(parsed, config.address),
    event: {
      id: createHash('sha256').update(JSON.stringify([sender, id])).digest('hex'),
      at,
      context: JSON.stringify({ id, references, subject: cleanSubject(parsed.subject) }),
    },
  };
}

export function replyHeaders(context) {
  const value = JSON.parse(context);
  // Only bounded RFC-style Message-IDs can become threading headers.
  if (!isMessageId(value?.id) || !Array.isArray(value.references) ||
      value.references.length > 2 || !value.references.every(isMessageId)) throw new Error('Invalid email thread.');
  const title = cleanSubject(value.subject) || 'Message';
  return {
    subject: /^re:/iu.test(title) ? title : 'Re: ' + title,
    inReplyTo: value.id,
    references: [...new Set([...value.references, value.id])],
  };
}
