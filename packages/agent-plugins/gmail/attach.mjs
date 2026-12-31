import { randomUUID } from 'node:crypto';

import { MailError } from './client.mjs';

export const maxAttachmentBytes = 3 * 1024 * 1024;
export const maxDraftFiles = 4;

export async function loadFile(files, { fileId, fileName }, signal, maxBytes = maxAttachmentBytes) {
  if (!files) throw new MailError('This host cannot provide files to attach.');
  const file = await files.read(fileId, { maxBytes, signal });
  if (!(file?.bytes instanceof Uint8Array)) throw new MailError('That file is not available to attach.');
  if (file.bytes.byteLength > maxBytes) {
    throw new MailError('The file is ' + file.bytes.byteLength + ' bytes. The attachment limit is ' + maxBytes + ' bytes.');
  }
  if (file.name !== fileName) throw new MailError('The file is named ' + JSON.stringify(file.name) + '. Pass that name as fileName.');
  return file;
}

export async function addDraftFiles(message, references, { files, signal, limits = {} }) {
  const maxFiles = limits.maxDraftFiles ?? maxDraftFiles;
  if (references.length > maxFiles) throw new MailError('Choose at most ' + maxFiles + ' files.');
  let raw = message.raw;
  let remaining = limits.maxAttachmentBytes ?? maxAttachmentBytes;
  for (const reference of references) {
    const file = await loadFile(files, reference, signal, remaining);
    remaining -= file.bytes.byteLength;
    raw = addAttachment(raw, file);
  }
  return { ...message, raw };
}

const wrap = bytes => Buffer.from(bytes).toString('base64').match(/.{1,76}/g)?.join('\r\n') ?? '';
const encodeName = name => encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());

function filePart({ name, mimeType, bytes }) {
  // A message or multipart type may not be sent base64 encoded.
  const type = /^(?!message\/|multipart\/)[\w.+-]+\/[\w.+-]+$/i.test(mimeType ?? '') ? mimeType : 'application/octet-stream';
  return ['Content-Type: ' + type, "Content-Disposition: attachment; filename*=UTF-8''" + encodeName(name),
    'Content-Transfer-Encoding: base64', '', wrap(bytes)].join('\r\n');
}

function mixedBoundary(fields) {
  const type = fields.find(field => /^content-type:/i.test(field)) ?? '';
  if (!/^content-type:\s*multipart\/mixed\s*;/i.test(type)) return;
  const match = /boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(type);
  return match?.[1] ?? match?.[2];
}

function splitMessage(raw) {
  // latin1 maps every byte to one character and back.
  const source = Buffer.from(raw, 'base64url').toString('latin1');
  const split = /\r?\n\r?\n/.exec(source);
  if (!split) throw new MailError('The saved draft could not be read for attaching.');
  const fields = source.slice(0, split.index).split(/\r?\n(?![ \t])/);
  const body = source.slice(split.index + split[0].length);
  return { fields, body };
}

const isContent = field => /^content-/i.test(field);
const wireBytes = wire => Buffer.from(wire, 'latin1').toString('base64url');

function* boundaries(body, boundary) {
  const open = '--' + boundary;
  const close = open + '--';
  for (const line of body.matchAll(/^--[^\r\n]*/gm)) {
    const marker = line[0].trimEnd();
    if (marker === open || marker === close) yield { index: line.index, closed: marker === close };
  }
}

// Adds a part around the saved bytes, so nothing already in the draft is re-encoded.
export function addAttachment(raw, file) {
  const { fields, body } = splitMessage(raw);
  const existing = mixedBoundary(fields);
  const end = existing ? Array.from(boundaries(body, existing)).find(marker => marker.closed)?.index : undefined;
  if (end !== undefined) {
    const wire = fields.join('\r\n') + '\r\n\r\n' + body.slice(0, end) + '--' + existing + '\r\n'
      + filePart(file) + '\r\n' + body.slice(end);
    return wireBytes(wire);
  }
  const boundary = 'jini-' + randomUUID();
  const outer = [...fields.filter(field => !isContent(field) && !/^mime-version:/i.test(field)),
    'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="' + boundary + '"'];
  const wire = [outer.join('\r\n'), '', '--' + boundary, ...fields.filter(isContent), '', body,
    '--' + boundary, filePart(file), '--' + boundary + '--', ''].join('\r\n');
  return wireBytes(wire);
}
