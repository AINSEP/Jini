import { emailCredential } from './credential.mjs';
import { maxLegacyUid, readEmailInbox, validCursor, withInbox } from './inbox.mjs';
import { deliverEmail, verifyEmailSmtp } from './smtp.mjs';

function tool(name, description, properties, required, handler, readOnlyHint = true) {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint, openWorldHint: true },
    argumentNormalization: { schemaInput: true },
    handler,
  };
}

function scopedCredential(env, scope) {
  // The host supplies this per-call vault grant out of band. Model arguments cannot unlock writes.
  return emailCredential(scope === 'write' ? env.EMAIL_APPROVED_SEND_CREDENTIAL : env.EMAIL_INBOX_CREDENTIAL);
}

function verifyAccount({ env, drivers }) {
  return async ({ ctx }) => {
    const config = scopedCredential(env, 'read');
    const input = { ...drivers, config, signal: ctx.signal };
    try {
      await Promise.all([withInbox(input, () => undefined), verifyEmailSmtp(input)]);
    } catch {
      // Connection errors can contain credentials or remote addresses.
      throw new Error('Could not verify the inbox and outbound mail login.');
    }
    return { id: config.address, label: config.address };
  };
}

function receiveMessages({ env, drivers, now }) {
  return async ({ args, ctx }) => {
    const config = scopedCredential(env, 'read');
    if (!validCursor(args.cursor)) {
      throw new Error('Invalid inbox checkpoint. Pass a checkpoint returned by channel_receive, or omit cursor to read recent mail.');
    }
    try {
      return await withInbox({ ...drivers, config, signal: ctx.signal }, (client, deadline) =>
        readEmailInbox({ client, deadline, config, cursor: args.cursor, parseMime: drivers.parseMime, now: now() }));
    } catch {
      // Report a failed poll without advancing the caller's checkpoint.
      return { updates: [], checkpoint: args.cursor, problem: true };
    }
  };
}

function sendMessage({ env, drivers }) {
  let consumed = false;
  return async ({ args, ctx }) => {
    if (consumed) throw new Error('An approved email delivery grant can only be used once.');
    const config = scopedCredential(env, 'write');
    // Consume before crossing an async boundary, including concurrent MCP requests.
    consumed = true;
    return deliverEmail({ ...drivers, config, peer: args.peer, text: args.text, context: args.context, signal: ctx.signal });
  };
}

export function createEmailTools({ env, drivers, now = Date.now }) {
  const cursor = { anyOf: [{ type: 'integer', minimum: 0, maximum: maxLegacyUid }, { type: 'string', pattern: '^(?:\\d{1,20}:)?\\d{1,10}$' }] };
  const peer = {
    type: 'object',
    properties: { chatId: { type: 'string', maxLength: 128 }, userId: { type: 'string', maxLength: 128 } },
    required: ['chatId', 'userId'],
    additionalProperties: false,
  };
  return [
    tool(
      'channel_inspect',
      'Verify the configured inbox (IMAP) and outgoing mail (SMTP) account login.\n' +
      'Use when: You need to confirm that the configured email mailbox credentials can connect to both IMAP and SMTP.\n' +
      'Don\'t use when: You want to read incoming emails — use channel_receive instead. To send an email, use channel_deliver.\n' +
      'Arguments: None. Pass {} or omit input.\n' +
      'Returns: { id, label } where both fields hold the verified mailbox email address.\n' +
      'Side effects: None — read-only; opens and closes read-only IMAP and SMTP verification connections without modifying mailbox state.\n' +
      'Fails when: Throws "Invalid email account configuration." when the stored credential is missing or malformed, or "Could not verify the inbox and outbound mail login." when either IMAP or SMTP verification fails.\n' +
      'Keywords: verify email, test mailbox, check email login, imap smtp status\n' +
      'Example requests: "Check if my email account is connected properly.", "Verify that inbox and outgoing mail work."',
      {}, [], verifyAccount({ env, drivers }),
    ),
    tool(
      'channel_receive',
      'Read recent authenticated messages from the configured email inbox.\n' +
      'Use when: You want to poll recent incoming emails (up to 8 per batch from the last 24 hours) and advance an inbox checkpoint.\n' +
      'Don\'t use when: You only want to verify the account connection — use channel_inspect instead. To send an email or reply, use channel_deliver.\n' +
      'Arguments: Optional cursor string matching `<uidValidity>:<uid>` from a prior call\'s checkpoint to resume after already-scanned messages. A bare UID number from an older host is also accepted; save the returned checkpoint in its place.\n' +
      'Returns: { updates, checkpoint, problem, notice? } (notice says a bare UID cursor could not be checked for a mailbox reset), where updates is an array of { cursor, message } entries, checkpoint is the next cursor string on success, and problem is true if polling failed (the supplied checkpoint is echoed, if present).\n' +
      'Side effects: None — opens INBOX with a read-only lock and never deletes, moves or marks messages read.\n' +
      'Fails when: Throws "Invalid email account configuration." for malformed credentials or "Invalid inbox checkpoint." for a malformed cursor; IMAP search or fetch failures return { updates: [], checkpoint, problem: true } instead of throwing.\n' +
      'Keywords: read email, check inbox, incoming emails, fetch mail, email messages\n' +
      'Example requests: "Check my inbox for new emails.", "Read the latest messages sent to my email."',
      { cursor }, [], receiveMessages({ env, drivers, now }),
    ),
    tool(
      'channel_deliver',
      'Send approved plain text or reply within an email thread to a direct recipient.\n' +
      'Use when: The host has granted a single-use send approval and you need to send an email or thread reply to one direct mailbox address.\n' +
      'Don\'t use when: You want to read incoming emails — use channel_receive instead. To verify account login, use channel_inspect.\n' +
      'Arguments: peer requires { chatId, userId } set to the same direct recipient email address (never the configured mailbox itself); text is required (1–1800 chars, non-blank); optional context (up to 1024 chars) supplies thread reply headers. The optional requestReply boolean is accepted but ignored.\n' +
      'Returns: { kind: "delivered", messageId, confirmation: "accepted" }, { kind: "confirmed-no-effect" } (SMTP 4xx), { kind: "permanent-failure" } (invalid recipient/text/context, SMTP 5xx or EAUTH/EENVELOPE/ETLS), or { kind: "uncertain" } (timeout or unconfirmed acceptance).\n' +
      'Side effects: Consumes the single-use send grant immediately and sends one outbound email over SMTP. Never retry automatically on uncertain outcomes.\n' +
      'Fails when: Throws "An approved email delivery grant can only be used once." if called more than once per grant, or "Invalid email account configuration." if the write credential is missing or invalid; SMTP or recipient validation failures return a structured kind instead of throwing.\n' +
      'Keywords: send email, reply email, email recipient, outbound mail\n' +
      'Example requests: "Send an email reply to the customer.", "Email them the confirmation details."',
      {
        peer, text: { type: 'string', minLength: 1, maxLength: 1800 }, context: { type: 'string', maxLength: 1024 },
        requestReply: { type: 'boolean' },
      }, ['peer', 'text'], sendMessage({ env, drivers }), false,
    ),
  ];
}

function asMcpTool(tool) {
  return {
    ...tool,
    async handler(request) {
      const value = await tool.handler(request);
      const structuredContent = JSON.parse(JSON.stringify(value));
      return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
    },
  };
}

export async function createEmailServer(required, options = {}) {
  // Load the optional MCP runtime only when the server is used.
  const moduleUrl = process.env.JINI_PLUGIN_MCP_MODULE;
  if (!moduleUrl?.startsWith('file:')) throw new Error('The host must supply the MCP runtime file URL.');
  const { createMcpToolServer } = await import(moduleUrl);
  return createMcpToolServer({
    name: 'email',
    version: '1.0.0',
    resolveBaseUrl: () => 'http://localhost',
    tools: createEmailTools(required).map(asMcpTool),
  }, { ...options, resultPaging: false });
}
