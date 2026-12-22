import { randomUUID } from 'node:crypto';

import { MailError } from './client.mjs';

export const maxAttachmentBytes = 3 * 1024 * 1024;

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
  if (!/^content-type:\s*multipart\/mixed/i.test(type)) return;
  const match = /boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(type);
  return match?.[1] ?? match?.[2];
}

// Adds a part around the saved bytes, so nothing already in the draft is re-encoded.
export function addAttachment(raw, file) {
  // latin1 maps every byte to one character and back.
  const source = Buffer.from(raw, 'base64url').toString('latin1');
  const split = /\r?\n\r?\n/.exec(source);
  if (!split) throw new MailError('The saved draft could not be read for attaching.');
  const fields = source.slice(0, split.index).split(/\r?\n(?![ \t])/);
  const body = source.slice(split.index + split[0].length);
  const existing = mixedBoundary(fields);
  const end = existing ? body.lastIndexOf('--' + existing + '--') : -1;
  if (end >= 0) {
    const wire = fields.join('\r\n') + '\r\n\r\n' + body.slice(0, end) + '--' + existing + '\r\n'
      + filePart(file) + '\r\n' + body.slice(end);
    return Buffer.from(wire, 'latin1').toString('base64url');
  }
  const boundary = 'jini-' + randomUUID();
  const isContent = field => /^content-/i.test(field);
  const outer = [...fields.filter(field => !isContent(field) && !/^mime-version:/i.test(field)),
    'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="' + boundary + '"'];
  const wire = [outer.join('\r\n'), '', '--' + boundary, ...fields.filter(isContent), '', body,
    '--' + boundary, filePart(file), '--' + boundary + '--', ''].join('\r\n');
  return Buffer.from(wire, 'latin1').toString('base64url');
}
