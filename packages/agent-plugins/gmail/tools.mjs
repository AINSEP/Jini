import { createMailboxClient, MailError } from './client.mjs';
import { createDraft, sendDraft, updateDraft } from './drafts.mjs';
import { listMessages, readThread } from './mailbox.mjs';

const text = (maxLength, minLength = 0) => ({ type: 'string', minLength, maxLength });
const range = (maximum, defaultValue) => ({ type: 'integer', minimum: 1, maximum, default: defaultValue });
const id = { ...text(256, 1), pattern: '^[A-Za-z0-9_-]+$(?![\\s\\S])' };
const address = {
  ...text(254, 3),
  pattern: "^[A-Za-z0-9!#$%&'*+/=?^_\x60{|}~-]+(?:\\.[A-Za-z0-9!#$%&'*+/=?^_\x60{|}~-]+)*@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$(?![\\s\\S])",
};
const recipients = { type: 'array', items: address, maxItems: 10 };
const draftFields = {
  to: { ...recipients, minItems: 1 }, cc: recipients, bcc: recipients,
  subject: { ...text(350), pattern: '^[^\\x00-\\x1f\\x7f]*$(?![\\s\\S])' },
  body: { ...text(48_000), pattern: '^[^\\x00]*$(?![\\s\\S])' },
};
const page = { limit: range(10, 8), pageToken: text(2048, 1) };
const version = { draftId: id, messageId: id };
const reviewed = { from: text(480, 1), to: text(480, 1), cc: text(480), bcc: text(480), subject: text(480), body: text(8100), htmlVersion: text(480), attachments: text(480) };

function descriptors() {
  return [
    { name: 'mail.search', description: 'Search the mailbox using provider query syntax.\nUse when: You need to find messages matching a search query such as a sender, subject or keyword.\nDon\'t use when: You only want unread inbox messages without a query — use mail.list_unread instead. To read one conversation in full, use mail.read_thread instead.\nArguments: query is required (1-1024 characters, provider query syntax). limit defaults to 8 and is at most 10; pageToken continues from a previous nextPageToken.\nReturns: messages (each with messageId, threadId, subject, from, date, unread, snippet) and nextPageToken (null when no more pages).\nSide effects: None — read-only.\nFails when: MailError `Connect the mailbox before using this tool.`; HTTP 401 `Mailbox sign-in expired. Reconnect the account.`; 403 `Mailbox access was denied. Check the account, scopes, and organization policy.`; 404 `The message, thread, or draft was not found.`; other statuses `Mailbox API returned HTTP <status>.`; unexpected failures return `The mailbox request failed. Check the mailbox before retrying a write.`.\nKeywords: search email, find message, mailbox, query, gmail\nExample requests: "Find emails from my manager about the budget.", "Search my inbox for receipts from last week."',
      properties: { query: text(1024, 1), ...page }, required: ['query'], run: listMessages },
    { name: 'mail.list_unread', description: 'List unread messages in the inbox.\nUse when: You want the unread messages in the inbox, with no search query.\nDon\'t use when: You need to search with query syntax — use mail.search instead. To read one thread in full, use mail.read_thread instead.\nArguments: limit defaults to 8 and is at most 10; pageToken continues from a previous nextPageToken.\nReturns: messages (each with messageId, threadId, subject, from, date, unread, snippet) and nextPageToken (null when no more pages).\nSide effects: None — read-only.\nFails when: MailError `Connect the mailbox before using this tool.`; HTTP 401 `Mailbox sign-in expired. Reconnect the account.`; 403 `Mailbox access was denied. Check the account, scopes, and organization policy.`; 404 `The message, thread, or draft was not found.`; other statuses `Mailbox API returned HTTP <status>.`; unexpected failures return `The mailbox request failed. Check the mailbox before retrying a write.`\nKeywords: unread, inbox, new mail, unread messages\nExample requests: "Show me my unread emails.", "What new mail do I have?"',
      properties: page, required: [], run: (request, args) => listMessages(request, { ...args, unread: true }) },
    { name: 'mail.read_thread', description: 'Read a thread chronologically or page back with beforeMessageId.\nUse when: You need the messages of one conversation, including recipients and a bounded excerpt of the inline plain-text body or provider snippet.\nDon\'t use when: You are looking for messages and do not have a thread ID — use mail.search instead. To list unread inbox messages, use mail.list_unread instead.\nArguments: threadId is required. beforeMessageId continues from a previous nextBeforeMessageId; limit defaults to 4 and is at most 4.\nReturns: threadId, totalMessages, messages (messageId, threadId, subject, from, date, unread, to, cc, replyTo, body, bodySource, bodyTruncated), and nextBeforeMessageId (null when no earlier page).\nSide effects: None — read-only.\nFails when: MailError `The message cursor is no longer in this thread. Read the latest page again.`; `Connect the mailbox before using this tool.`; HTTP 401 `Mailbox sign-in expired. Reconnect the account.`; 403 `Mailbox access was denied. Check the account, scopes, and organization policy.`; 404 `The message, thread, or draft was not found.`; other statuses `Mailbox API returned HTTP <status>.`; unexpected failures return `The mailbox request failed. Check the mailbox before retrying a write.`\nKeywords: read thread, conversation, messages, open email\nExample requests: "Show me the whole email conversation with Alex.", "Read the latest messages in this thread."',
      properties: { threadId: id, beforeMessageId: id, limit: range(4, 4) }, required: ['threadId'], run: readThread },
    { name: 'mail.create_draft', description: 'Save a plain-text draft. Use the parent message ID for a threaded reply.\nUse when: You want to save a new plain-text email or reply as a draft without sending it.\nDon\'t use when: You are changing an existing draft — use mail.update_draft instead. To send a reviewed draft, use mail.send_draft instead.\nArguments: to (1-10 addresses) and body are required; cc and bcc are optional (up to 10 addresses each); subject is required for a new message and inherited (and must not conflict) for a reply; replyToMessageId is the parent message ID for a threaded reply.\nReturns: draftId, messageId, threadId, body excerpt with bodyTruncated, and sendReview (the displayed sender, recipients, subject, attachments, message text and HTML note, or null when they could not be reviewed).\nSide effects: Creates a draft in the mailbox; requires host approval for this write. Does not send anything.\nFails when: Host approval fails with `This mailbox change requires approval.`; MailError `Provide a subject for a new message.`; `A threaded reply uses the selected message’s subject.`; `The selected message has no usable reply headers.`; `Connect the mailbox before using this tool.`; HTTP 401/403/404 messages; unexpected failures return `The mailbox request failed. Check the mailbox before retrying a write.`\nKeywords: new draft, write email, save draft, compose, reply draft\nExample requests: "Draft a reply to this email saying I will attend.", "Save an email to Sam about the launch as a draft."',
      properties: { ...draftFields, replyToMessageId: id }, required: ['to', 'body'], run: createDraft, write: true },
    { name: 'mail.update_draft', description: 'Replace a draft using the current message ID and complete recipients and body.\nUse when: You need to change an existing plain-text draft while supplying the full recipient set and body.\nDon\'t use when: You are creating a new draft — use mail.create_draft instead. To send the draft, use mail.send_draft instead.\nArguments: draftId and messageId identify the current draft version; to (1-10 addresses) and body are required; cc, bcc and subject are optional. All recipients and the body replace the draft\'s contents.\nReturns: draftId, messageId (the new current version), threadId, body excerpt with bodyTruncated, and sendReview (or null when not reviewable).\nSide effects: Replaces the draft in the mailbox; requires host approval for this write. Does not send anything.\nFails when: Host approval fails with `This mailbox change requires approval.`; MailError `This draft changed. Review the current version before editing or sending.`; `Edit this draft in the mailbox to preserve attachments or rich formatting.`; `A threaded draft keeps its original subject.`; `Connect the mailbox before using this tool.`; HTTP 401/403/404 messages; unexpected failures return `The mailbox request failed. Check the mailbox before retrying a write.`\nKeywords: edit draft, update email, change draft, revise message\nExample requests: "Change the draft subject to Project update.", "Update the draft to also send it to Priya."',
      properties: { ...version, ...draftFields }, required: ['draftId', 'messageId', 'to', 'body'], run: updateDraft, write: true },
    { name: 'mail.send_draft', description: 'Send a reviewed draft using both IDs and the exact sendReview fields.\nUse when: A draft has been reviewed and you have its current draftId and messageId plus the exact sender, recipients (from, to, cc, bcc) and subject shown in the review (plus body, and attachments and htmlVersion when the review has them); the user expects the message to be sent now.\nDon\'t use when: You still need to change the draft — use mail.update_draft instead. To save a new draft, use mail.create_draft instead.\nArguments: draftId, messageId, from, to, cc, bcc and subject are all required; they must match the current draft version and the approved review exactly. attachments is required when the draft has attachments and lists each name, type and size. body is required when the draft has text: pass sendReview.body unchanged, including its "[cut, N more characters]" marker when the text is long. htmlVersion is required when sendReview has a non-empty one; it says whether an HTML version exists and whether its text differs.\nReturns: sent: true, messageId (the sent message ID) and threadId.\nSide effects: Sends the email from the mailbox — irreversible and external. Requires host approval for this write. Do not retry blindly after an error.\nFails when: Host approval fails with `This mailbox change requires approval.`; MailError `This draft changed. Review the current version before editing or sending.`; `The sender, recipients, or subject differ from the approved review. Review the draft again.`; `The attachments differ from the approved review. The draft now has: <list>. Review the draft again.`; `The message text differs from the approved review. The draft now reads: <text>. Review the draft again.`; `The HTML note differs from the approved review. The draft now has: <note> Review the draft again.`; `The mailbox did not return the reviewed draft contents.`; a send failure ends with `Check Sent and Drafts before retrying.`; `Connect the mailbox before using this tool.`; HTTP 401/403/404 messages; unexpected failures return `The mailbox request failed. Check the mailbox before retrying a write.`\nKeywords: send email, send draft, deliver message, mail it\nExample requests: "Send the draft I just reviewed.", "Go ahead and send that email."',
      properties: { ...version, ...reviewed }, required: ['draftId', 'messageId', 'from', 'to', 'cc', 'bcc', 'subject'],
      run: sendDraft, write: true, external: true },
  ];
}

function toolFailure(error) {
  // Unexpected provider errors can echo mailbox data or credentials.
  const message = error instanceof MailError ? error.message : 'The mailbox request failed. Check the mailbox before retrying a write.';
  return { isError: true, content: [{ type: 'text', text: message }] };
}

function makeHandler({ descriptor, accessToken, authorizeWrite }) {
  return async ({ args, ctx }) => {
    // The scope and approval come from the host alone, never from tool arguments.
    if (descriptor.write && !authorizeWrite(descriptor.name)) return toolFailure(new MailError('This mailbox change requires approval.'));
    try {
      const request = createMailboxClient({ accessToken, fetch: ctx.fetchImpl, signal: ctx.signal });
      return { content: [], structuredContent: await descriptor.run(request, args) };
    } catch (error) {
      return toolFailure(error);
    }
  };
}

/** Publish credential-free tool schemas for a host-scoped mailbox grant. */
export function createMailboxTools({ accessToken, authorizeWrite }) {
  return descriptors().map(descriptor => ({
    name: descriptor.name,
    description: descriptor.description,
    inputSchema: { type: 'object', properties: descriptor.properties, required: descriptor.required, additionalProperties: false },
    annotations: { readOnlyHint: !descriptor.write, destructiveHint: descriptor.external === true, openWorldHint: true },
    handler: makeHandler({ descriptor, accessToken, authorizeWrite }),
  }));
}
