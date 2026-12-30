import { addDraftFiles } from './attach.mjs';
import { MailError } from './client.mjs';
import { displayHeader, encodeMessage, excerpt, header, htmlText, messageIds, replyThread, verifiedPartText } from './message.mjs';
import { preserveDraft } from './preserve.mjs';

export const draftPath = id => 'drafts/' + encodeURIComponent(id);
const reviewFields = ['from', 'to', 'cc', 'bcc', 'subject'];

async function readReplyContext(request, replyToMessageId) {
  const parent = await request({
    path: 'messages/' + encodeURIComponent(replyToMessageId),
    query: { format: 'metadata', metadataHeaders: ['Message-ID', 'References', 'Subject'] },
  });
  const [messageId] = messageIds(header(parent.payload, 'Message-ID'));
  // A thread ID alone cannot supply the RFC reply headers.
  if (!messageId || !parent.threadId) throw new MailError('The selected message has no usable reply headers.');
  return {
    subject: displayHeader(header(parent.payload, 'Subject')),
    thread: replyThread({ id: parent.threadId, parent: messageId, references: header(parent.payload, 'References') }),
  };
}

export async function readVersion(request, { draftId, messageId }, format) {
  const draft = await request({ path: draftPath(draftId), query: { format } });
  // Saving another revision changes the provider's current message ID.
  if (draft.message?.id !== messageId) throw new MailError('This draft changed. Review the current version before editing or sending.');
  return draft.message;
}

function isAttachment(part) {
  const { filename, mimeType } = part ?? {};
  return Boolean(filename) || /^attachment(?:[\s;]|$)/i.test(header(part, 'Content-Disposition').trim())
    || Boolean(mimeType) && !/^(text\/(plain|html)$|multipart\/)/.test(mimeType);
}

function leafParts(part) {
  // An attached message has parts of its own but is one file to the reader.
  if (part?.mimeType?.startsWith('multipart/') && !isAttachment(part) && part.parts?.length) {
    return part.parts.flatMap(leafParts);
  }
  return [part];
}

// The provider often gives an attached email no size of its own, only its parts'.
function partSize(part) {
  return part.body?.size || (part.parts ?? []).reduce((total, child) => total + partSize(child), 0);
}

// An attached email of unknown size says nothing rather than claim to be empty.
function sizeNote(part) {
  const size = partSize(part);
  return !size && part.mimeType?.startsWith('message/') ? '' : `, ${size} bytes`;
}

// Names are quoted so that one file cannot pose as two entries.
function listAttachments(payload) {
  return leafParts(payload).filter(isAttachment)
    .map(part => `${JSON.stringify(part.filename || part.mimeType)} (${part.mimeType}${sizeNote(part)})`)
    .join('; ');
}

export const maxDraftBodyCharacters = 48_000;
const shownLimit = 8000;
const lines = text => text.replace(/\r\n?/g, '\n');

// Preserve the established excerpt when a draft edit keeps the existing MIME text.
function shownBody(text) {
  const characters = Array.from(text);
  if (characters.length <= shownLimit) return text;
  return `${characters.slice(0, shownLimit).join('')}\n[cut, ${characters.length - shownLimit} more characters]`;
}

function htmlNote(plain, html) {
  if (!html.length) return '';
  const words = text => text.replace(/\s+/g, '');
  const same = words(plain) === words(htmlText(html.join('\n')));
  return 'An HTML version is included. ' + (same ? 'Its text matches the plain text.'
    : 'Its text differs from the plain text, so check the draft in the mailbox before sending.');
}

const unreadableBody = 'Exactly one complete, readable plain-text body could not be verified. Review and send this draft in the mailbox.';
const unavailableReview = sendReviewUnavailable => ({ sendReview: null, sendReviewUnavailable });

export const savedReviewUnavailable = unavailableReview(
  'The saved draft could not be read for send approval. Open it in the mailbox to review it.',
);

export function reviewDraft(payload) {
  // The earlier preview rule was:
  // Every unnamed text part is sent as message text, so all of them are shown.
  // The send card has one body field. It verifies one plain-text part and checks any HTML alternatives.
  const parts = leafParts(payload).filter(part => !isAttachment(part));
  const plain = parts.filter(part => part?.mimeType === 'text/plain');
  if (plain.length !== 1) return unavailableReview(unreadableBody);
  // Text the mailbox holds back cannot be shown, so it cannot be approved.
  // A missing or unfetched body is different from a readable, zero-byte text part.
  const text = verifiedPartText(plain[0]);
  if (text === undefined || parts.some(part => !part?.mimeType || part.mimeType.startsWith('multipart/'))) {
    return unavailableReview(unreadableBody);
  }
  const html = parts.filter(part => part.mimeType === 'text/html').map(verifiedPartText);
  if (html.some(part => part === undefined)) {
    return unavailableReview('The HTML version could not be reviewed in full. Review and send this draft in the mailbox.');
  }

  const body = lines(text);
  // A partial body cannot be used as the approved send text.
  if (body.length > maxDraftBodyCharacters && Array.from(body).length > maxDraftBodyCharacters) {
    return unavailableReview('The message text is too long to show in full for approval. Review and send it in the mailbox.');
  }

  const fields = reviewFields.map(name => [name, displayHeader(header(payload, name))]);
  fields.push(['attachments', listAttachments(payload)]);
  // A confirmation must show every recipient and the complete subject.
  // Attachments are held to the same rule.
  if (fields.some(([, value]) => excerpt(value, 480).truncated)) {
    return unavailableReview('The message headers or attachments could not be shown in full. Review and send this draft in the mailbox.');
  }
  return { sendReview: { ...Object.fromEntries(fields), body, htmlVersion: htmlNote(body, html) } };
}

async function reviewSavedDraft(request, { id: draftId, message }, body) {
  const { id: messageId, threadId } = message ?? {};
  const preview = excerpt(body, 5200);
  let review = savedReviewUnavailable;
  try {
    // Metadata reads omit the parts that name the attachments.
    const current = await readVersion(request, { draftId, messageId }, 'full');
    review = reviewDraft(current.payload);
  } catch {
    // Saving succeeded. Return the draft even when it cannot be reviewed for sending.
  }
  return { draftId, messageId, threadId, body: preview.text, bodyTruncated: preview.truncated, ...review };
}

async function sender(request) {
  const profile = await request({ path: 'profile' });
  return profile.emailAddress;
}

export async function createDraft(request, input, options = {}) {
  const context = input.replyToMessageId ? await readReplyContext(request, input.replyToMessageId) : { subject: input.subject };
  // Replies inherit the selected subject and new messages need an explicit subject.
  if (context.subject === undefined) throw new MailError('Provide a subject for a new message.');
  if (input.subject !== undefined && input.subject !== context.subject) {
    throw new MailError('A threaded reply uses the selected message’s subject.');
  }

  const from = await sender(request);
  const encoded = encodeMessage({ ...input, ...context, from });
  const message = await addDraftFiles(encoded, input.files ?? [], options);
  const draft = await request({ path: 'drafts', method: 'POST', body: { message } });
  return reviewSavedDraft(request, draft, input.body);
}

function canReplaceAsPlainText(payload) {
  return payload?.mimeType === 'text/plain' && !payload.filename && !payload.body?.attachmentId;
}

// Reconstructing rich or attached MIME as text would silently drop content.
// Such a draft is edited in place around its saved MIME instead.
function needsPreservation(payload) {
  if (canReplaceAsPlainText(payload)) return false;
  if (!payload?.parts?.length && payload?.mimeType !== 'text/html') {
    throw new MailError('The mailbox did not return the parts of this draft. Edit this draft in the mailbox to preserve attachments or rich formatting.');
  }
  return true;
}

function editableContext(current, input) {
  const { payload, threadId } = current;
  const preserve = needsPreservation(payload);
  const [parent] = messageIds(header(payload, 'In-Reply-To'));
  const original = displayHeader(header(payload, 'Subject'));
  // Changing the subject of a reply can break provider threading.
  if (parent && input.subject !== undefined && input.subject !== original) {
    throw new MailError('A threaded draft keeps its original subject.');
  }
  const thread = parent && threadId
    ? replyThread({ id: threadId, parent, references: header(payload, 'References') }) : undefined;
  return { from: header(payload, 'From'), subject: input.subject ?? original, thread, preserve };
}

export async function updateDraft(request, input, options = {}) {
  const current = await readVersion(request, input, 'full');
  const context = editableContext(current, input);
  const from = context.from || await sender(request);
  const encoded = encodeMessage({ ...input, ...context, from });
  if (context.preserve) {
    const { raw } = await readVersion(request, input, 'raw');
    if (typeof raw !== 'string' || !raw) throw new MailError('The mailbox did not return the draft contents.');
    // A long text is shown cut, so the cut form also means "leave the text alone".
    encoded.raw = preserveDraft(raw, encoded.raw, { body: input.body, shown: text => [text, lines(shownBody(text))] });
  }
  const message = await addDraftFiles(encoded, input.files ?? [], options);
  const draft = await request({ path: draftPath(input.draftId), method: 'PUT', body: { message } });
  return reviewSavedDraft(request, draft, input.body);
}

function checkReview(review, input) {
  // The approval is tied to both draft IDs and an exact set of displayed fields.
  if (!review?.to || !review.from || reviewFields.some(name => review[name] !== input[name])) {
    throw new MailError('The sender, recipients, or subject differ from the approved review. Review the draft again.');
  }
  checkReviewedContent(review, input);
}

function checkReviewedContent(review, input) {
  if ((input.attachments ?? '') !== review.attachments) {
    throw new MailError(`The attachments differ from the approved review. The draft now has: ${review.attachments || 'none'}. Review the draft again.`);
  }
  if (input.body !== review.body) {
    throw new MailError(`The message text differs from the approved review. The draft now reads: ${JSON.stringify(review.body)}. Review the draft again.`);
  }
  if ((input.htmlVersion ?? '') !== review.htmlVersion) {
    throw new MailError(`The HTML note differs from the approved review. The draft now has: ${review.htmlVersion || 'none'} Review the draft again.`);
  }
}

export async function sendDraft(request, input) {
  const current = await readVersion(request, input, 'full');
  const { sendReview, sendReviewUnavailable } = reviewDraft(current.payload);
  if (!sendReview) throw new MailError(sendReviewUnavailable);
  checkReview(sendReview, input);
  const { raw, threadId } = await readVersion(request, input, 'raw');
  // Without the reviewed MIME, the provider could send a newer revision by draft ID alone.
  if (typeof raw !== 'string' || !raw) throw new MailError('The mailbox did not return the reviewed draft contents.');

  try {
    const sent = await request({ path: 'drafts/send', method: 'POST', body: { id: input.draftId, message: { raw, threadId } } });
    return { sent: true, messageId: sent.id, threadId: sent.threadId };
  } catch (error) {
    // Transport failure may occur after the message was accepted. Never suggest automatic retry.
    const detail = error instanceof MailError ? error.message + ' ' : '';
    throw new MailError(detail + 'Check Sent and Drafts before retrying.');
  }
}
