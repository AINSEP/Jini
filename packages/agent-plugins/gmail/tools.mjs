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
const reviewed = { from: text(480, 1), to: text(480, 1), cc: text(480), bcc: text(480), subject: text(480) };

function descriptors() {
  return [
    { name: 'mail.search', description: 'Search the mailbox using provider query syntax.',
      properties: { query: text(1024, 1), ...page }, required: ['query'], run: listMessages },
    { name: 'mail.list_unread', description: 'List unread messages in the inbox.',
      properties: page, required: [], run: (request, args) => listMessages(request, { ...args, unread: true }) },
    { name: 'mail.read_thread', description: 'Read a thread chronologically or page back with beforeMessageId.',
      properties: { threadId: id, beforeMessageId: id, limit: range(4, 4) }, required: ['threadId'], run: readThread },
    { name: 'mail.create_draft', description: 'Save a plain-text draft. Use the parent message ID for a threaded reply.',
      properties: { ...draftFields, replyToMessageId: id }, required: ['to', 'body'], run: createDraft, write: true },
    { name: 'mail.update_draft', description: 'Replace a draft using the current message ID and complete recipients and body.',
      properties: { ...version, ...draftFields }, required: ['draftId', 'messageId', 'to', 'body'], run: updateDraft, write: true },
    { name: 'mail.send_draft', description: 'Send a reviewed draft using both IDs and the exact sendReview fields.',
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
