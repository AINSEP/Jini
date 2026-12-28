import { MailError } from './client.mjs';
import { decodeText, htmlText } from './message.mjs';

const mailboxEdit = 'Pass the current text unchanged to update only the recipients or subject, or edit the text in the mailbox.';
const unreadable = 'The mailbox did not return the draft attachments.';

// latin1 maps every byte to one character and back, so untouched parts stay byte for byte.
function splitHeaders(source) {
  // A part without headers starts with the blank line itself.
  const leading = /^\r?\n/.exec(source);
  if (leading) return { fields: [], body: source.slice(leading[0].length), bodyStart: leading[0].length };
  const split = /\r?\n\r?\n/.exec(source);
  if (!split) throw new MailError('The saved draft could not be read for updating.');
  const bodyStart = split.index + split[0].length;
  return { fields: source.slice(0, split.index).split(/\r?\n(?![ \t])/), body: source.slice(bodyStart), bodyStart };
}

const fieldName = field => field.slice(0, field.indexOf(':')).trim().toLowerCase();
const fieldValue = (fields, name) => {
  const field = fields.find(entry => fieldName(entry) === name);
  return field ? field.slice(field.indexOf(':') + 1).replace(/\r?\n[ \t]+/g, ' ').trim() : '';
};
const parameter = (value, name) => {
  const match = new RegExp(';\\s*' + name + '\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))', 'i').exec(value);
  return match?.[1] ?? match?.[2];
};

function markers(body, boundary) {
  const open = '--' + boundary;
  return Array.from(body.matchAll(/^--[^\r\n]*/gm))
    .map(line => ({ index: line.index, length: line[0].length, marker: line[0].trimEnd() }))
    .filter(line => line.marker === open || line.marker === open + '--');
}

// Child ranges end before the line break that belongs to the following delimiter.
function childRanges(body, boundary) {
  const found = markers(body, boundary);
  const close = found.findIndex(line => line.marker === '--' + boundary + '--');
  if (close < 1) throw new MailError(unreadable);
  return found.slice(0, close).map((line, index) => {
    const start = line.index + line.length + /^\r?\n/.exec(body.slice(line.index + line.length))?.[0].length;
    const next = found[index + 1].index;
    const end = next - (body[next - 2] === '\r' ? 2 : 1);
    if (!(start <= end)) throw new MailError(unreadable);
    return { start, end };
  });
}

/** Parse a part into a tree whose offsets point into the original message. */
function parsePart(source, offset = 0) {
  const { fields, body, bodyStart } = splitHeaders(source);
  const contentType = fieldValue(fields, 'content-type') || 'text/plain';
  const type = contentType.split(';')[0].trim().toLowerCase();
  const disposition = fieldValue(fields, 'content-disposition');
  const named = /^attachment\b/i.test(disposition) || parameter(disposition, 'filename\\*?') !== undefined
    || parameter(contentType, 'name\\*?') !== undefined;
  const node = { start: offset, end: offset + source.length, fields, body, type, contentType, named, children: [] };
  if (!type.startsWith('multipart/') || named) return node;
  const boundary = parameter(contentType, 'boundary');
  if (!boundary) throw new MailError(unreadable);
  node.children = childRanges(body, boundary)
    .map(({ start, end }) => parsePart(body.slice(start, end), offset + bodyStart + start));
  return node;
}

// Unnamed text parts are what a reader sees as the message text.
function textParts(node) {
  if (node.children.length) return node.children.flatMap(textParts);
  return !node.named && (node.type === 'text/plain' || node.type === 'text/html') ? [node] : [];
}

function decodePart({ fields, body, contentType }) {
  const encoding = fieldValue(fields, 'content-transfer-encoding').toLowerCase();
  let bytes = Buffer.from(body, 'latin1');
  if (encoding === 'base64') bytes = Buffer.from(body, 'base64');
  if (encoding === 'quoted-printable') {
    bytes = Buffer.from(body.replace(/=\r?\n/g, '')
      .replace(/=([a-f0-9]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))), 'latin1');
  }
  return decodeText(bytes, parameter(contentType, 'charset'));
}

const lines = text => text.replace(/\r\n?/g, '\n').trimEnd();

function currentText(parts) {
  const plain = parts.filter(part => part.type === 'text/plain');
  return lines(plain.length ? plain.map(decodePart).join('\n') : htmlText(parts.map(decodePart).join('\n')));
}

const wrapperTags = new Set(['html', 'head', 'body', 'meta', 'div', 'p', 'br', 'span']);
const wrapperAttributes = /^(?:\s+(?:dir|charset|content|http-equiv)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))*\s*\/?$/i;

// Only a bare wrapper around the same words can be dropped without losing anything.
function isBareHtml(html, text) {
  const tags = html.replace(/<!--[\s\S]*?-->|<!doctype[^>]*>/gi, '').matchAll(/<\/?([a-z][\w:-]*)([^>]*)>/gi);
  const bare = Array.from(tags).every(([, tag, rest]) => wrapperTags.has(tag.toLowerCase()) && wrapperAttributes.test(rest));
  const words = value => value.replace(/\s+/g, '');
  return bare && words(htmlText(html)) === words(text);
}

// A mixed draft may place attachment parts before the message body.
function messageBodyChild(node, firstText) {
  if (node.type === 'multipart/related') return node.children[0];
  return firstText && node.children.find(part => part.start <= firstText.start && firstText.end <= part.end);
}

/** The one node the new plain text can replace, or a refusal that says why not. */
function textNode(root, parts) {
  let node = root;
  while (node.type === 'multipart/mixed' || node.type === 'multipart/related') {
    const child = messageBodyChild(node, parts[0]);
    if (!child) break;
    node = child;
  }
  const inside = textParts(node);
  if (inside.length !== parts.length) {
    throw new MailError('The text of this draft was not changed: it is split across several parts, so replacing it would lose some. ' + mailboxEdit);
  }
  if (!['text/plain', 'text/html', 'multipart/alternative'].includes(node.type) || node.named
    || node.children.some(child => !inside.includes(child))) {
    throw new MailError('The text of this draft was not changed: its ' + node.type + ' body cannot be rewritten from plain text. ' + mailboxEdit);
  }
  const current = currentText(inside);
  if (inside.some(part => part.type === 'text/html' && !isBareHtml(decodePart(part), current))) {
    throw new MailError('The text of this draft was not changed: its formatted HTML version (styling, links or inline images) cannot be rewritten from plain text. ' + mailboxEdit);
  }
  return node;
}

const isContent = field => /^content-/i.test(field);
const replaced = new Set(['from', 'to', 'cc', 'bcc', 'subject', 'in-reply-to', 'references', 'mime-version', 'date', 'message-id']);

/**
 * Apply new headers, and new text when it differs, around the saved MIME.
 * `replacement` is the plain-text message built from the update; `shown` lists
 * the forms of the current text that count as unchanged.
 */
export function preserveDraft(raw, replacement, { body, shown }) {
  const source = Buffer.from(raw, 'base64url').toString('latin1');
  const root = parsePart(source);
  const parts = textParts(root);
  const next = splitHeaders(Buffer.from(replacement, 'base64url').toString('latin1'));
  const current = currentText(parts);
  const unchanged = parts.length > 0 && shown(current).includes(lines(body));
  const target = unchanged ? undefined : textNode(root, parts);

  const extra = root.fields.filter(field => !isContent(field) && !replaced.has(fieldName(field)));
  const headers = [...next.fields.filter(field => !isContent(field)), ...extra];
  const content = next.fields.filter(isContent);
  const rootStart = source.length - root.body.length;
  let rootContent = root.fields.filter(isContent);
  let rootBody = root.body;
  if (target === root) {
    rootContent = content;
    rootBody = next.body;
  } else if (target) {
    rootBody = source.slice(rootStart, target.start) + [...content, '', next.body].join('\r\n') + source.slice(target.end);
  }
  // Keep the boundary, the existing attachment parts and any epilogue byte for byte.
  return Buffer.from([...headers, ...rootContent, '', rootBody].join('\r\n'), 'latin1').toString('base64url');
}
