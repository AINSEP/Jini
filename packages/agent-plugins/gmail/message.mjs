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

function decodeWord(_word, charset, encoding, text) {
  if (encoding.toLowerCase() === 'b') return decodeText(Buffer.from(text, 'base64'), charset);
  const quoted = text.replaceAll('_', ' ').replace(/=([a-f0-9]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  return decodeText(Buffer.from(quoted, 'latin1'), charset);
}

/** Decode an inline text part with its declared charset. */
export function partText(part) {
  const charset = /charset\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(header(part, 'Content-Type'));
  return decodeText(Buffer.from(part.body.data, 'base64url'), charset?.[1] ?? charset?.[2]);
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
