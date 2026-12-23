import { addAttachment, maxAttachmentBytes } from './attach.mjs';
import { MailError } from './client.mjs';
import { draftPath, readVersion, reviewDraft } from './drafts.mjs';
import { displayHeader, excerpt, header } from './message.mjs';

const field = (payload, name) => displayHeader(header(payload, name));

async function draftRow(request, { id }) {
  const { message } = await request({ path: draftPath(id), query: { format: 'metadata' } });
  const short = name => excerpt(field(message.payload, name), 200).text;
  return { draftId: id, messageId: message.id, threadId: message.threadId, to: short('to'),
    subject: short('subject'), date: short('date'), snippet: excerpt(message.snippet ?? '', 240).text };
}

export async function listDrafts(request, { limit = 8, pageToken }) {
  const page = await request({ path: 'drafts', query: { maxResults: limit, pageToken } });
  const drafts = await Promise.all((page.drafts ?? []).map(draft => draftRow(request, draft)));
  return { drafts, nextPageToken: page.nextPageToken ?? null };
}

export async function readDraft(request, { draftId }) {
  const { message } = await request({ path: draftPath(draftId), query: { format: 'full' } });
  return { draftId, messageId: message.id, threadId: message.threadId, sendReview: reviewDraft(message.payload) };
}

export async function deleteDraft(request, input) {
  const { payload } = await readVersion(request, input, 'full');
  // The approval card shows these arguments, so they must be what the draft holds.
  const actual = Object.fromEntries(['to', 'cc', 'bcc', 'subject'].map(name => [name, field(payload, name)]));
  if (Object.entries(actual).some(([name, value]) => (input[name] ?? '') !== value)) {
    throw new MailError(`The recipients or subject do not match this draft, so it was not deleted. It has: ${excerpt(JSON.stringify(actual), 1200).text}.`);
  }
  await request({ path: draftPath(input.draftId), method: 'DELETE' });
  return { deleted: true, draftId: input.draftId };
}

async function loadFile(files, { fileId, fileName }, signal) {
  const file = await files.read(fileId, { maxBytes: maxAttachmentBytes, signal });
  if (!file?.bytes) throw new MailError('That file is not available to attach.');
  if (file.bytes.byteLength > maxAttachmentBytes) {
    throw new MailError(`The file is ${file.bytes.byteLength} bytes. The attachment limit is ${maxAttachmentBytes} bytes.`);
  }
  if (file.name !== fileName) throw new MailError(`The file is named ${JSON.stringify(file.name)}. Pass that name as fileName.`);
  return file;
}

export async function attachFile(request, input, { files, signal }) {
  const { raw, threadId } = await readVersion(request, input, 'raw');
  if (typeof raw !== 'string' || !raw) throw new MailError('The mailbox did not return the draft contents.');
  const file = await loadFile(files, input, signal);
  const draft = await request({ path: draftPath(input.draftId), method: 'PUT',
    body: { message: { raw: addAttachment(raw, file), ...(threadId ? { threadId } : {}) } } });
  const messageId = draft.message?.id;
  let sendReview = null;
  try {
    sendReview = reviewDraft((await readVersion(request, { draftId: input.draftId, messageId }, 'full')).payload);
  } catch {
    // Attaching succeeded. Return the new version even when it cannot be reviewed.
  }
  return { draftId: input.draftId, messageId, threadId: draft.message?.threadId, sendReview };
}
