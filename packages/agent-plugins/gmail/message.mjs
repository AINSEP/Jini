import { MailError } from './client.mjs';

export function header(payload, name) {
  const key = name.toLowerCase();
  const value = payload?.headers?.find(entry => entry.name.toLowerCase() === key)?.value ?? '';
  return value.replace(/\r?\n[ \t]+/g, ' ');
}

export function decodeText(bytes, charset = 'utf-8') {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    // Unknown charsets in incoming email still allow a best-effort preview.
    return bytes.toString('utf8');
  }
}

function partCharset(part) {
  const charset = /charset\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(header(part, 'Content-Type'));
  return charset?.[1] ?? charset?.[2] ?? 'utf-8';
}

export function partText(part) {
  return decodeText(Buffer.from(part.body?.data ?? '', 'base64url'), partCharset(part));
}

function verifiedInlineBytes(data, size) {
  if (typeof data !== 'string') return undefined;
  const bytes = Buffer.from(data, 'base64url');
  const encoded = bytes.toString('base64url');
  const padded = encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '=');
  if ((data !== encoded && data !== padded) || (size !== undefined && size !== bytes.length)) return undefined;
  return bytes;
}

// A preview can tolerate an incomplete decode. A send review needs every byte.
export function verifiedPartText(part) {
  const { data, size, attachmentId } = part.body ?? {};
  if (attachmentId) return undefined;
  if (data === undefined && size === 0) return '';
  const bytes = verifiedInlineBytes(data, size);
  if (!bytes) return undefined;
  try {
    const text = new TextDecoder(partCharset(part), { fatal: true }).decode(bytes);
    return text.includes('\0') ? undefined : text;
  } catch {
    return undefined;
  }
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const breaks = /<\/?(?:address|article|blockquote|br|dd|div|dl|dt|footer|h[1-6]|header|hr|li|ol|p|pre|section|table|td|th|tr|ul)\b[^>]*>/gi;

function decodeEntity(match, name) {
  if (name[0] !== '#') return entities[name.toLowerCase()] ?? match;
  const code = Number(name.slice(1).replace(/^x/i, '0x'));
  return code <= 0x10ffff ? String.fromCodePoint(code) : match;
}

/** The words a reader of the HTML sees, for comparison with the plain text. */
export function htmlText(html) {
  return html.replace(/<!--[\s\S]*?-->|<(head|script|style)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(breaks, '\n').replace(/<[^>]*>/g, '')
    .replace(/&(#x[a-f0-9]+|#\d+|[a-z]+);/gi, decodeEntity)
    .replace(/[^\S\n]+/g, ' ').replace(/ ?\n[\n ]*/g, '\n').trim();
}

function decodeWord(_word, charset, encoding, text) {
  if (encoding.toLowerCase() === 'b') return decodeText(Buffer.from(text, 'base64'), charset);
  const quoted = text.replaceAll('_', ' ').replace(/=([a-f0-9]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  return decodeText(Buffer.from(quoted, 'latin1'), charset);
}

export function displayHeader(value) {
  return value.replace(/(\?=)[ \t]+(?==\?)/g, '$1').replace(/=\?([^?\s]+)\?([bq])\?([^?]*)\?=/gi, decodeWord);
}

export function excerpt(value, limit) {
  let size = 0;
  let offset = 0;
  for (const character of value) {
    // Count JSON escaping as well as UTF-8 so previews fit the host result budget.
    size += Buffer.byteLength(JSON.stringify(character)) - 2;
    if (size > limit) return { text: value.slice(0, offset), truncated: true };
    offset += character.length;
  }
  return { text: value, truncated: false };
}

function encodeBase64(text) {
  return Buffer.from(text, 'utf8').toString('base64').match(/.{1,76}/g)?.join('\r\n') ?? '';
}

function encodeSubject(subject) {
  if (subject.length <= 65 && /^[\x20-\x7e]*$/.test(subject)) return subject;
  const words = [];
  let chunk = '';
  for (const character of subject) {
    // Fold on complete characters, leaving room for encoded-word delimiters.
    if (Buffer.byteLength(chunk + character) > 42) {
      words.push(chunk);
      chunk = '';
    }
    chunk += character;
  }
  if (chunk) words.push(chunk);
  return words.map(word => '=?UTF-8?B?' + encodeBase64(word) + '?=').join('\r\n ');
}

export function messageIds(value) {
  return (value.match(/<[^<>\s\x00-\x1f\x7f]{1,240}>/g) ?? []).slice(-10);
}

export function replyThread({ id, parent, references }) {
  return { id, parent, refs: [...messageIds(references).filter(ref => ref !== parent), parent] };
}

export function encodeMessage({ from, to, cc = [], bcc = [], subject, body, thread }) {
  // Provider-supplied From values must be single line to avoid header injection.
  if (!from || /[\x00-\x1f\x7f]/.test(from)) throw new MailError('The provider did not supply a usable sender address.');
  const addresses = (label, values) => values.length ? [label + ': ' + values.join(',\r\n ')] : [];
  const fields = [
    'From: ' + from, ...addresses('To', to), ...addresses('Cc', cc), ...addresses('Bcc', bcc),
    'Subject: ' + encodeSubject(subject),
    ...(thread ? ['In-Reply-To: ' + thread.parent, 'References: ' + thread.refs.join('\r\n ')] : []),
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64',
  ];
  const wire = fields.join('\r\n') + '\r\n\r\n' + encodeBase64(body.replace(/\r\n|\r|\n/g, '\r\n')) + '\r\n';
  return { raw: Buffer.from(wire).toString('base64url'), ...(thread ? { threadId: thread.id } : {}) };
}
